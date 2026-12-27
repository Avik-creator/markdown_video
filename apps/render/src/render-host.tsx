import {
  applyNarrationDurations,
  generateCaptions,
  getTimelineSegments,
  parseMarkdownFull,
  type ParseResult,
} from "@markdown-video/core";
import {
  getSceneAtTime,
  SceneFrame,
} from "@markdown-video/scenes";
import { useEffect, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import type { RenderPageConfig } from "./render-config";
import { createSceneImageTracker, type ImageLoadFailure } from "./scene-images";

export const MAX_RENDER_MARKDOWN_BYTES = 2 * 1024 * 1024;

export const RENDER_EMOJI_FONT_FAMILY = "Noto Color Emoji";

/**
 * The nine Google families next/font serves in the editor, plus the bundled
 * color emoji face. Keeping this list beside the loader makes a missing
 * @font-face rule fail during load() rather than after hundreds of frames have
 * silently been rasterized in a fallback.
 */
export const REQUIRED_RENDER_FONT_FAMILIES = [
  "Inter",
  "Playfair Display",
  "Merriweather",
  "IBM Plex Mono",
  "Geist Mono",
  "JetBrains Mono",
  "Fira Code",
  "Source Code Pro",
  "Inconsolata",
  RENDER_EMOJI_FONT_FAMILY,
] as const;

// Scene typography uses regular through bold weights. IBM Plex Mono is the
// only non-variable text family here, so loading the full range also verifies
// that all four of its static weight files are present. Noto Color Emoji has
// only a 400 face and needs an emoji probe string so its unicode-range shards
// participate in the load/check calls.
const REQUIRED_FONT_WEIGHTS = [400, 500, 600, 700] as const;
const EMOJI_FONT_WEIGHTS = [400] as const;
const FONT_TEST_STRING = "Markdown Video 123";
const EMOJI_FONT_TEST_STRING = "😀";

function fontContract(family: (typeof REQUIRED_RENDER_FONT_FAMILIES)[number]) {
  return {
    weights: family === RENDER_EMOJI_FONT_FAMILY ? EMOJI_FONT_WEIGHTS : REQUIRED_FONT_WEIGHTS,
    testString: family === RENDER_EMOJI_FONT_FAMILY ? EMOJI_FONT_TEST_STRING : FONT_TEST_STRING,
  };
}

interface RenderDocumentState {
  parsed: ParseResult;
  time: number;
}

interface RenderHostApi {
  setState: (next: RenderDocumentState | null) => void;
}

let hostApi: RenderHostApi | null = null;
let resolveHostReady: (api: RenderHostApi) => void = () => undefined;
const hostReady = new Promise<RenderHostApi>((resolve) => {
  resolveHostReady = resolve;
});
let activeParsed: ParseResult | null = null;
let sceneImages = createSceneImageTracker();
let imageUrls: Readonly<Record<string, string>> = {};
let lastLook: string | null = null;

function resolveImageSource(src: string) {
  return Object.hasOwn(imageUrls, src) ? imageUrls[src] : src;
}

/** Failures name the source written in the document, not the URL serving it. */
function documentImageFailures(): ImageLoadFailure[] {
  const sources = new Map(Object.entries(imageUrls).map(([src, url]) => [url, src]));
  return sceneImages
    .failures()
    .map((failure) => ({ ...failure, src: sources.get(failure.src) ?? failure.src }));
}
let operationQueue: Promise<void> = Promise.resolve();

function registerHost(api: RenderHostApi) {
  hostApi = api;
  resolveHostReady(api);
}

function unregisterHost(api: RenderHostApi) {
  if (hostApi === api) {
    hostApi = null;
  }
}

function enqueueRenderOperation<T>(operation: (api: RenderHostApi) => Promise<T>): Promise<T> {
  const result = operationQueue.then(async () => operation(await hostReady));
  operationQueue = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

function commitRenderState(api: RenderHostApi, next: RenderDocumentState | null) {
  // load/seek are invoked by the headless driver outside React events and
  // lifecycles, so flushSync is safe here and gives the driver a real commit
  // boundary instead of a merely scheduled concurrent render.
  flushSync(() => {
    api.setState(next);
  });
}

function nextAnimationFrame() {
  return new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });
}

/**
 * Wait for the capture-relevant settling point after a commit: scene images are
 * decoded and pending font loads complete, then one animation frame gives React passive effects (notably
 * the transition controls.set writes) a chance to flush before paint/capture.
 */
async function waitForCommittedFrame() {
  await sceneImages.settle(document.images);
  await document.fonts.ready;
  await nextAnimationFrame();
}

async function assertRequiredFontsLoaded() {
  const loadFailures: string[] = [];

  await Promise.all(
    REQUIRED_RENDER_FONT_FAMILIES.flatMap((family) => {
      const { weights, testString } = fontContract(family);
      return weights.map(async (weight) => {
        const fontFaceSet = await document.fonts
          .load(`${weight} 16px "${family}"`, testString)
          .catch(() => [] as FontFace[]);

        if (fontFaceSet.length === 0) {
          loadFailures.push(`${family} ${weight}`);
        }
      });
    })
  );

  await document.fonts.ready;

  const checkFailures = REQUIRED_RENDER_FONT_FAMILIES.flatMap((family) => {
    const { weights, testString } = fontContract(family);
    return weights
      .filter(
        (weight) => !document.fonts.check(`${weight} 16px "${family}"`, testString)
      )
      .map((weight) => `${family} ${weight}`);
  });

  const failures = [...new Set([...loadFailures, ...checkFailures])];
  if (failures.length > 0) {
    throw new Error(`Required render fonts did not load: ${failures.join(", ")}`);
  }
}

async function loadMarkdown(
  api: RenderHostApi,
  markdown: string,
  options: LoadOptions
): Promise<number> {
  if (typeof markdown !== "string") {
    throw new TypeError("window.__mv.load(markdown) requires a markdown string");
  }
  if (new TextEncoder().encode(markdown).byteLength > MAX_RENDER_MARKDOWN_BYTES) {
    throw new Error(`Markdown input exceeds ${MAX_RENDER_MARKDOWN_BYTES} bytes`);
  }

  const document = parseMarkdownFull(markdown);
  const parsed = {
    ...document,
    scenes: applyNarrationDurations(document.scenes, options.narrationDurations ?? {}),
  };
  const { totalDuration } = getTimelineSegments(parsed.scenes);

  sceneImages = createSceneImageTracker();
  imageUrls = options.imageUrls ?? {};
  lastLook = null;
  commitRenderState(api, { parsed, time: 0 });
  activeParsed = parsed;
  markdownVideoRenderBridge.totalDuration = totalDuration;

  // Verify the complete host font contract once per document. Seeks can then
  // stay cheap while still failing loudly if a font file or variable is wrong.
  await assertRequiredFontsLoaded();
  await waitForCommittedFrame();

  return totalDuration;
}

async function seekToTime(api: RenderHostApi, time: number): Promise<boolean> {
  if (!activeParsed) {
    throw new Error("window.__mv.load(markdown) must finish before seek(t)");
  }
  if (!Number.isFinite(time) || time < 0) {
    throw new TypeError("window.__mv.seek(t) requires a finite non-negative time in seconds");
  }

  commitRenderState(api, { parsed: activeParsed, time });
  await waitForCommittedFrame();

  // Scenes draw only with DOM and inline styles, both derived from the time,
  // so equal markup means an equal picture and lets the driver skip a capture.
  const look = document.body.innerHTML;
  const changed = look !== lastLook;
  lastLook = look;
  // The styles are set, but a capture shows what was painted last, which on a
  // fast page can still be the frame before.
  if (changed) await nextAnimationFrame();
  return changed;
}

export interface LoadOptions {
  /** URLs to load document image sources from, for hosts that serve local files. */
  imageUrls?: Record<string, string>;
  /** Length in seconds of the narration made for each scene, by scene index. */
  narrationDurations?: Record<number, number>;
}

export interface MarkdownVideoRenderBridge {
  load: (markdown: string, options?: LoadOptions) => Promise<number>;
  /** Show a time. Resolves to false when the page is identical to the last seek. */
  seek: (time: number) => Promise<boolean>;
  /** Images of the loaded document that could not be shown in any seek so far. */
  imageFailures: () => ImageLoadFailure[];
  totalDuration: number;
}

/**
 * Public capture bridge. Operations are serialized because seek screenshots
 * are inherently ordered; a later seek must never commit before an earlier one
 * has reached its capture-ready animation frame.
 */
export const markdownVideoRenderBridge: MarkdownVideoRenderBridge = {
  totalDuration: 0,
  load(markdown, options = {}) {
    return enqueueRenderOperation((api) => loadMarkdown(api, markdown, options));
  },
  seek(time) {
    return enqueueRenderOperation((api) => seekToTime(api, time));
  },
  imageFailures: documentImageFailures,
};

export function RenderHost({ config }: { config: RenderPageConfig }) {
  const [state, setState] = useState<RenderDocumentState | null>(null);

  useEffect(() => {
    const api: RenderHostApi = {
      setState: (next) => setState(next),
    };
    registerHost(api);
    return () => unregisterHost(api);
  }, []);

  // Caption cues are a pure function of the parsed document and the host
  // locale — the same inputs the CLI uses for the sidecar files — so the
  // burned text can never diverge from the downloadable SRT/VTT. They are
  // computed only when the host configuration enables burn-in; with burn-in
  // off the frame receives no captions prop at all and renders markup
  // identical to a host without the feature.
  const captionCues = useMemo(
    () =>
      config.burnCaptions && state
        ? generateCaptions(state.parsed, {
            activeLocale: config.activeLocale,
          })
        : [],
    [config.burnCaptions, config.activeLocale, state]
  );

  if (!state) {
    return null;
  }

  const { currentScene, sceneTime } = getSceneAtTime(state.parsed.scenes, state.time);
  if (!currentScene) {
    return null;
  }

  return (
    <SceneFrame
      scene={currentScene}
      sceneTime={sceneTime}
      aspectRatio={config.aspectRatio}
      resolveSrc={resolveImageSource}
      {...(captionCues.length > 0
        ? { captions: { cues: captionCues, time: state.time } }
        : {})}
      localization={{
        strings: state.parsed.localizationStrings,
        locales: state.parsed.locales,
        defaultLocale: state.parsed.defaultLocale,
        activeLocale: config.activeLocale,
      }}
      style={{
        // The browser exporter squares the capture clone so JPEG frames contain
        // scene pixels rather than a black matte in rounded corners. The render
        // page uses the same capture surface; the editor-only rounded shell is
        // display chrome, not part of the video.
        borderRadius: 0,
        boxShadow: "none",
      }}
    />
  );
}
