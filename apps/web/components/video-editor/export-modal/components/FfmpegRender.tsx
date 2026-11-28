"use client";

import type { FFmpeg } from "@ffmpeg/ffmpeg";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Loader2,
  CheckCircle2,
  AlertCircle,
  Download,
  X,
  Film,
} from "lucide-react";
import { toast } from "sonner";
import { useVideoStore } from "@/lib/use-video-store";
import {
  EXPORT_EVENT_NAMES,
  buildExportEventProperties,
  isCancellationError,
  trackExportEvent,
} from "@/lib/analytics";
import {
  buildMusicAudioFilter,
  buildMusicInputArgs,
  buildMusicOutputArgs,
  createRenderPlan,
  generateCaptionSidecars,
  getFrameFileName,
  validateBrowserExportInput,
  type Scene,
} from "@markdown-video/core";
import {
  RenderRunTracker,
  applyRenderLayoutToClone,
  applyRenderLayoutToElement,
  ensureRenderLayout,
  chooseExportEncoder,
  computeEncodeProgressPercent,
  copyFrameData,
  createFrameTimeEstimator,
  disableSnapdomCapture,
  disableWebCodecsExport,
  formatEta,
  getBackgroundTabPauseMessage,
  getBrowserVideoEncodingSettings,
  getExportArtifactNames,
  isSnapdomCaptureDisabled,
  isWebCodecsExportDisabled,
  withTimeout,
} from "../utils/export-utils";
import {
  fetchBrowserMusicData,
  buildWebCodecsMusicRemuxArgs,
} from "../utils/export-media";
import {
  createWebCodecsMp4Encoder,
  isWebCodecsExportSupported,
  selectWebCodecsVideoConfig,
  WebCodecsEncoderError,
  type WebCodecsMp4Encoder,
} from "../utils/webcodecs-export";
import {
  renderMusicAudioBuffer,
  selectWebCodecsAudioCodec,
  WEBCODECS_AUDIO_BITRATE,
} from "../utils/webcodecs-audio";
import { warmBrowserAssetSources } from "@/lib/assets/asset-resolution";
import {
  beginExportCaptionBurn,
  endExportCaptionBurn,
} from "../utils/export-burn-captions";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";

interface FileUploaderProps {
  /** Lazily loads the shared ffmpeg.wasm core; only runs that need it call it. */
  ensureFFmpeg: () => Promise<FFmpeg>;
}

type RenderStatus =
  | "idle"
  | "preparing"
  | "capturing"
  | "encoding"
  | "complete"
  | "error";

type ActiveRun = {
  generation: number;
  controller: AbortController;
  phase: "preparing" | "capturing" | "encoding";
  // The ffmpeg instance this run loaded via ensureFFmpeg, or null when the
  // run never needed the compatibility encoder (WebCodecs MP4 path).
  ffmpeg: FFmpeg | null;
  // True only while an ffmpeg.exec call is in flight. WebCodecs encodes
  // without the wasm worker, so "encoding" alone no longer implies the
  // worker is busy.
  ffmpegBusy: boolean;
};

class RenderCancelledError extends Error {
  constructor() {
    super("Rendering cancelled");
    this.name = "RenderCancelledError";
  }
}

class FrameCaptureTimeoutError extends Error {
  constructor() {
    super("Frame capture timed out");
    this.name = "FrameCaptureTimeoutError";
  }
}

// Marks a run's failure as originating in frame capture (the repeated-failure
// ceiling or an unrecoverable first frame), so the run-level catch can flip
// the snapdom compatibility flag. `detail` carries the underlying cause.
export class FrameCaptureError extends Error {
  detail: string;
  constructor(message: string, detail: string) {
    super(message);
    this.name = "FrameCaptureError";
    this.detail = detail;
  }
}

// html2canvas-pro interprets imageTimeout as milliseconds. A finite budget is
// important because zero disables image-load timeouts entirely: one stalled
// image request could otherwise leave capture forever indistinguishable from a
// very slow export. Fifteen seconds is generous for foreground browser assets
// without making a genuinely stuck resource unbounded.
export const CAPTURE_IMAGE_TIMEOUT_MS = 15_000;
export const MAX_CONSECUTIVE_FRAME_CAPTURE_FAILURES = 3;
// Hard ceiling for one frame's rasterize+encode. The timer starts only after
// the requestAnimationFrame waits so a throttled background tab stalls before
// it, not inside it — this guards against a genuinely hung html2canvas, not
// against the page being hidden.
export const FRAME_CAPTURE_TIMEOUT_MS = 30_000;

// Music fetching and offline decode share one budget: the same-origin fetch
// in fetchBrowserMusicData has no timeout of its own, so a stalled server or
// connection used to leave the run in "Preparing" forever.
export const MUSIC_LOAD_TIMEOUT_MS = 30_000;

export function describeFrameCaptureContext(
  scenes: readonly Pick<Scene, "duration" | "type">[],
  timeSeconds: number,
) {
  let sceneStart = 0;
  for (let index = 0; index < scenes.length; index++) {
    const scene = scenes[index];
    const sceneEnd = sceneStart + Math.max(0, scene.duration);
    if (timeSeconds < sceneEnd || index === scenes.length - 1) {
      return `scene ${index + 1} (${scene.type}) at ${timeSeconds.toFixed(2)}s`;
    }
    sceneStart = sceneEnd;
  }
  return `time ${timeSeconds.toFixed(2)}s`;
}

export function createRepeatedFrameCaptureError(
  scenes: readonly Pick<Scene, "duration" | "type">[],
  frameIndex: number,
  fps: number,
) {
  const timeSeconds = frameIndex / fps;
  return new Error(
    `Frame capture failed ${MAX_CONSECUTIVE_FRAME_CAPTURE_FAILURES} times in a row at frame ${frameIndex + 1} (${describeFrameCaptureContext(scenes, timeSeconds)}). Check whether the scene contains an image or resource that cannot load in this browser.`,
  );
}

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new RenderCancelledError());
      return;
    }

    const timeout = setTimeout(() => {
      signal.removeEventListener("abort", handleAbort);
      resolve();
    }, ms);

    function handleAbort() {
      clearTimeout(timeout);
      reject(new RenderCancelledError());
    }

    signal.addEventListener("abort", handleAbort, { once: true });
  });
}

export default function FfmpegRender({ ensureFFmpeg }: FileUploaderProps) {
  const [status, setStatus] = useState<RenderStatus>("idle");
  const [progress, setProgress] = useState(0);
  const [currentFrame, setCurrentFrame] = useState(0);
  const [totalFrames, setTotalFrames] = useState(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [captionUrls, setCaptionUrls] = useState<{ srt: string; vtt: string } | null>(null);
  const [outputFileName, setOutputFileName] = useState("video.mp4");
  const [errorMessage, setErrorMessage] = useState("");
  const [captureEta, setCaptureEta] = useState<string | null>(null);
  const [encodeElapsedSec, setEncodeElapsedSec] = useState(0);
  const [hiddenPaused, setHiddenPaused] = useState(false);
  const [ffmpegLoading, setFfmpegLoading] = useState(false);
  const [musicSkippedReason, setMusicSkippedReason] = useState<string | null>(
    null
  );

  const [runTracker] = useState(() => new RenderRunTracker());
  const activeRunRef = useRef<ActiveRun | null>(null);
  const mountedRef = useRef(true);
  // Restores the live preview's styles if a snapdom run ends while it still
  // holds the render layout (cancel, error, unmount).
  const previewLayoutRestoreRef = useRef<(() => void) | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const captionUrlsRef = useRef<{ srt: string; vtt: string } | null>(null);
  const encodeStartedAtRef = useRef<number | null>(null);

  const totalDuration = useVideoStore((state) => state.totalDuration);
  const sceneCount = useVideoStore((state) => state.scenes.length);
  const exportSettings = useVideoStore((state) => state.exportSettings);
  const seekTo = useVideoStore((state) => state.seekTo);
  const pause = useVideoStore((state) => state.pause);

  const exportValidation = validateBrowserExportInput({
    sceneCount,
    totalDuration,
    fps: exportSettings.fps,
  });

  const replacePreviewUrl = useCallback((url: string | null) => {
    const previousUrl = previewUrlRef.current;
    if (previousUrl && previousUrl !== url) {
      URL.revokeObjectURL(previousUrl);
    }
    previewUrlRef.current = url;
    setPreviewUrl(url);
  }, []);

  const replaceCaptionUrls = useCallback((urls: { srt: string; vtt: string } | null) => {
    const previousUrls = captionUrlsRef.current;
    if (previousUrls && previousUrls !== urls) {
      URL.revokeObjectURL(previousUrls.srt);
      URL.revokeObjectURL(previousUrls.vtt);
    }
    captionUrlsRef.current = urls;
    setCaptionUrls(urls);
  }, []);

  const resetRenderState = useCallback(() => {
    setStatus("idle");
    setProgress(0);
    setCurrentFrame(0);
    setTotalFrames(0);
    setErrorMessage("");
    setCaptureEta(null);
    setEncodeElapsedSec(0);
    setHiddenPaused(false);
    setFfmpegLoading(false);
    replacePreviewUrl(null);
    replaceCaptionUrls(null);
  }, [replacePreviewUrl, replaceCaptionUrls]);

  const cancelActiveRun = useCallback(() => {
    const activeRun = activeRunRef.current;
    if (!activeRun) return false;

    activeRun.controller.abort();
    runTracker.cancelRun(activeRun.generation);
    activeRunRef.current = null;

    // Restore the live preview now: a new run can start immediately after
    // this cancel, and it must read the original styles, not render layout.
    previewLayoutRestoreRef.current?.();
    previewLayoutRestoreRef.current = null;

    // Terminate only when an ffmpeg.exec call is actually in flight: it is
    // long-running CPU work that abort alone cannot stop promptly. On the
    // WebCodecs path aborting rejects the encoder directly, and cancelling
    // during capture or finalize must never terminate the shared worker.
    if (activeRun.ffmpegBusy && activeRun.ffmpeg) {
      try {
        activeRun.ffmpeg.terminate();
      } catch (error) {
        console.error("Failed to terminate FFmpeg:", error);
      }
    }

    return true;
  }, [runTracker]);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      const activeRun = activeRunRef.current;
      if (activeRun) {
        activeRun.controller.abort();
        runTracker.cancelRun(activeRun.generation);
        activeRunRef.current = null;

        // The parent intentionally keeps an idle worker warm across modal
        // closes, so an in-flight exec must be stopped here before it can
        // continue as detached CPU work in that reusable worker.
        if (activeRun.ffmpegBusy && activeRun.ffmpeg) {
          try {
            activeRun.ffmpeg.terminate();
          } catch {
            // Termination is best-effort during unmount.
          }
        }
      }

      previewLayoutRestoreRef.current?.();
      previewLayoutRestoreRef.current = null;

      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
      if (captionUrlsRef.current) {
        URL.revokeObjectURL(captionUrlsRef.current.srt);
        URL.revokeObjectURL(captionUrlsRef.current.vtt);
        captionUrlsRef.current = null;
      }
    };
  }, [runTracker]);

  // Capture waits on requestAnimationFrame, which background tabs throttle to
  // a halt. Surface that as an explicit "paused" message instead of letting
  // frozen progress look like a hang.
  useEffect(() => {
    if (status !== "preparing" && status !== "capturing") return;
    const handleVisibilityChange = () => {
      setHiddenPaused(
        getBackgroundTabPauseMessage(document.visibilityState) !== null
      );
    };
    handleVisibilityChange();
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () =>
      document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [status]);

  useEffect(() => {
    if (status !== "encoding") return;
    const timer = setInterval(() => {
      if (encodeStartedAtRef.current !== null) {
        setEncodeElapsedSec(
          Math.floor((Date.now() - encodeStartedAtRef.current) / 1000)
        );
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [status]);

  const handleReset = () => {
    cancelActiveRun();
    resetRenderState();
  };

  const render = async (options?: { autoRetry?: boolean }) => {
    if (!exportValidation.valid) {
      toast.error(exportValidation.reason ?? "Export is not available");
      return;
    }

    if (activeRunRef.current) {
      return;
    }

    // Find the scene preview element
    const previewElement = document.querySelector(
      '[data-scene-preview="true"]'
    ) as HTMLElement;
    if (!previewElement) {
      toast.error(
        "Scene preview not found. Please ensure the preview is visible."
      );
      return;
    }

    const generation = runTracker.beginRun();
    const controller = new AbortController();
    const activeRun: ActiveRun = {
      generation,
      controller,
      phase: "preparing",
      ffmpeg: null,
      ffmpegBusy: false,
    };
    activeRunRef.current = activeRun;

    const isCurrentRun = () =>
      mountedRef.current &&
      !controller.signal.aborted &&
      runTracker.isCurrent(generation);

    const throwIfNotCurrent = () => {
      if (!isCurrentRun()) {
        throw new RenderCancelledError();
      }
    };

    setStatus("preparing");
    setProgress(0);
    setCurrentFrame(0);
    setTotalFrames(0);
    setErrorMessage("");
    setCaptureEta(null);
    setEncodeElapsedSec(0);
    setHiddenPaused(false);
    setMusicSkippedReason(null);
    replacePreviewUrl(null);
    replaceCaptionUrls(null);

    // The render plan and output parameters are pure functions of the
    // current settings, so computing them before the run starts lets the
    // analytics payload and the pipeline share one set of values.
    const state = useVideoStore.getState();
    const renderPlan = createRenderPlan({
      resolution: exportSettings.resolution,
      projectAspectRatio: state.aspectRatio,
      format: exportSettings.format,
      quality: exportSettings.quality,
    });
    const outputFps = exportValidation.outputFps;
    const totalFrameCount = exportValidation.totalFrameCount;
    const format = exportSettings.format || "mp4";
    const artifactNames = getExportArtifactNames(generation, format);
    const captionSidecars = generateCaptionSidecars(
      {
        scenes: state.scenes,
        locales: state.locales,
        localizationStrings: state.localizationStrings,
        defaultLocale: state.defaultLocale,
      },
      { activeLocale: state.activeLocale }
    );
    const hasCaptions = captionSidecars.cues.length > 0;
    const burnCaptions = exportSettings.burnCaptions === true && hasCaptions;
    // GIF containers cannot carry audio. Music is intentionally ignored there
    // rather than silently producing an invalid or player-hostile file.
    // `let`, not `const`: a track that fails to load or decode downgrades to
    // a music-free export (warning toast + complete-state line) instead of
    // failing the run.
    let music = format === "gif" ? undefined : state.music;

    // Privacy-preserving usage analytics: export settings, output geometry,
    // and scene type counts only — never markdown, scene content, or URLs.
    // The encoder property is filled in after WebCodecs config selection,
    // before the started event fires.
    const exportAnalyticsBase = {
      format,
      resolution: exportSettings.resolution,
      quality: exportSettings.quality,
      speed: exportSettings.speed,
      fps: outputFps,
      aspectRatio: renderPlan.aspectRatio,
      width: renderPlan.width,
      height: renderPlan.height,
      durationSeconds: totalDuration,
      totalFrames: totalFrameCount,
      scenes: state.scenes,
    };
    // snapdom is the export capture path; html2canvas stays as the
    // compatibility renderer after a runtime capture failure in this tab.
    const useSnapdom = !isSnapdomCaptureDisabled();
    const captureEngine: "snapdom" | "html2canvas" = useSnapdom
      ? "snapdom"
      : "html2canvas";

    let exportEventProperties = buildExportEventProperties({
      ...exportAnalyticsBase,
      capture: captureEngine,
    });

    let frameDirectory = "";
    let frameExtension = "jpg";
    let framesAttempted = 0;
    let mp4Encoder: WebCodecsMp4Encoder | null = null;
    // The ffmpeg instance this run loaded via ensureFFmpeg (null when the run
    // took the WebCodecs path with no ffmpeg work). Mirrored on activeRun for
    // cancel/unmount terminate and the finally MEMFS cleanup.
    let runFfmpeg: FFmpeg | null = null;
    // Run-local restore: cancelActiveRun/unmount invoke it through the ref;
    // this run's finally calls it directly (a no-op if already restored).
    let restorePreviewLayout: (() => void) | null = null;

    try {
      // Ensure all fonts are loaded before capture
      await document.fonts.ready;
      throwIfNotCurrent();

      const html2canvas = useSnapdom
        ? null
        : (await import("html2canvas-pro")).default;
      let snapdom: typeof import("@zumer/snapdom").snapdom | null = null;
      if (useSnapdom) {
        try {
          snapdom = (await import("@zumer/snapdom")).snapdom;
        } catch (error) {
          // A failed chunk load (deploy skew, offline) is a capture-start
          // failure: take the flag + compatibility-renderer path.
          throw new FrameCaptureError(
            "Frame capture could not start",
            `snapdom failed to load: ${
              error instanceof Error ? error.message : String(error)
            }`
          );
        }
      }
      throwIfNotCurrent();

      frameExtension = renderPlan.frameExtension;

      // WebCodecs is only an MP4-family option. GIF keeps the ffmpeg.wasm
      // pipeline regardless of encoder support.
      const webCodecsConfig =
        format !== "gif" &&
        isWebCodecsExportSupported() &&
        !isWebCodecsExportDisabled()
          ? await selectWebCodecsVideoConfig({
              width: renderPlan.width,
              height: renderPlan.height,
              fps: outputFps,
              quality: exportSettings.quality,
            })
          : null;
      throwIfNotCurrent();
      const encoderKind = chooseExportEncoder({ format, webCodecsConfig });

      // On the WebCodecs path with music, an available AAC encoder means the
      // track is muxed in the same pass — no ffmpeg remux, no MEMFS write.
      let webCodecsAudioPath: "native" | "wasm" | null = null;
      if (music && encoderKind === "webcodecs" && webCodecsConfig) {
        webCodecsAudioPath = await selectWebCodecsAudioCodec();
        throwIfNotCurrent();
      }

      // Music is resolved before the started event and before ffmpeg loads,
      // so a track that fails already reads as "no music" for both: the
      // export continues without audio rather than failing, and no ffmpeg
      // download happens just for a remux there is nothing left to remux.
      // Fetch and offline decode share one 30s budget — the same-origin
      // fetch has no timeout of its own.
      let musicData: Uint8Array | null = null;
      let musicAudioBuffer: AudioBuffer | null = null;
      if (music) {
        const musicTrack = music;
        try {
          const loaded = await withTimeout(
            (async () => {
              const data = await fetchBrowserMusicData(
                musicTrack.src,
                controller.signal
              );
              throwIfNotCurrent();
              // Render the whole track once, offline, with volume+fade as a
              // Web Audio gain schedule — the same shape as the ffmpeg filters.
              const buffer = webCodecsAudioPath
                ? await renderMusicAudioBuffer({
                    musicData: data,
                    music: musicTrack,
                    totalDuration,
                  })
                : null;
              throwIfNotCurrent();
              return { data, buffer };
            })(),
            MUSIC_LOAD_TIMEOUT_MS,
            () =>
              new Error(
                `timed out after ${MUSIC_LOAD_TIMEOUT_MS / 1000}s`
              )
          );
          musicData = loaded.data;
          musicAudioBuffer = loaded.buffer;
        } catch (musicError) {
          // A cancellation during music loading is still a cancellation,
          // never the warning path.
          if (
            !isCurrentRun() ||
            (musicError instanceof DOMException &&
              musicError.name === "AbortError") ||
            musicError instanceof RenderCancelledError
          ) {
            throw musicError;
          }
          const reason =
            musicError instanceof Error
              ? musicError.message
              : String(musicError);
          toast.warning(
            `Music "${musicTrack.src}" couldn't be loaded (${reason}) — exporting without music.`
          );
          setMusicSkippedReason(reason);
          music = undefined;
        }
      }

      const audioEngine = !music
        ? "none"
        : webCodecsAudioPath === "native"
          ? "aac-webcodecs"
          : webCodecsAudioPath === "wasm"
            ? "aac-wasm"
            : "aac-ffmpeg";
      // The encoder segment records the rate mode too: webcodecs-q<QP> when
      // constant-QP was probed available, webcodecs-vbr otherwise.
      const encoderToken =
        encoderKind === "webcodecs"
          ? typeof webCodecsConfig?.quantizer === "number"
            ? `webcodecs-q${webCodecsConfig.quantizer}` as const
            : "webcodecs-vbr"
          : "ffmpeg";
      exportEventProperties = buildExportEventProperties({
        ...exportAnalyticsBase,
        encoder: encoderToken,
        audio: audioEngine,
      });
      trackExportEvent(EXPORT_EVENT_NAMES.started, exportEventProperties);

      // The 32 MB ffmpeg core is loaded only by runs that need it: GIF, the
      // legacy encoder path, or music on the remux fallback. The loading
      // message is part of the preparing phase.
      const needsFfmpeg =
        encoderKind !== "webcodecs" ||
        (music !== undefined && webCodecsAudioPath === null);
      if (needsFfmpeg) {
        setFfmpegLoading(true);
        try {
          runFfmpeg = await ensureFFmpeg();
        } catch (error) {
          throw new Error(
            `Could not load the compatibility encoder (${
              error instanceof Error ? error.message : String(error)
            }).`
          );
        } finally {
          setFfmpegLoading(false);
        }
        activeRun.ffmpeg = runFfmpeg;
        throwIfNotCurrent();
      }
      const ffmpeg = runFfmpeg as FFmpeg;

      const params = getBrowserVideoEncodingSettings(
        exportSettings.quality,
        exportSettings.speed
      );

      setTotalFrames(totalFrameCount);

      // The bytes were fetched above; only the ffmpeg paths still need them,
      // staged into MEMFS for the remux exec or the libx264 filter graph.
      if (music && musicData && !webCodecsAudioPath) {
        await ffmpeg.writeFile(artifactNames.musicFileName, musicData, {
          signal: controller.signal,
        });
        throwIfNotCurrent();
      }

      if (encoderKind === "webcodecs" && webCodecsConfig) {
        mp4Encoder = createWebCodecsMp4Encoder({
          config: webCodecsConfig,
          fps: outputFps,
          totalFrames: totalFrameCount,
          signal: controller.signal,
          audio: musicAudioBuffer
            ? { buffer: musicAudioBuffer, bitrate: WEBCODECS_AUDIO_BITRATE }
            : undefined,
        });
      } else {
        frameDirectory = artifactNames.frameDirectory;
        await ffmpeg.createDir(frameDirectory, { signal: controller.signal });
        throwIfNotCurrent();
      }

      // Burn-in is DOM composition, not an ffmpeg filter: publishing the
      // sidecar cues makes the preview shell composite them inside the
      // captured scene frame. Every frame html2canvas rasterizes from this
      // point on already contains the captions, with the full Unicode
      // coverage of the document's real fonts — no MEMFS sidecar, no
      // bundled Latin-only TTF, no libass inside ffmpeg.wasm.
      // Uploaded image blobs are lazy IndexedDB reads. Warm all document
      // references before frame seeking begins so capture cannot race the
      // asynchronous object-url cache on a scene's first visible frame.
      await warmBrowserAssetSources(state.markdown);
      throwIfNotCurrent();

      if (burnCaptions) {
        beginExportCaptionBurn(captionSidecars.cues);
      }

      // Pause playback and seek to start
      pause();
      seekTo(0);
      await sleep(500, controller.signal);
      throwIfNotCurrent();

      // snapdom measures the live element's box before cloning, so the
      // html2canvas onclone trick cannot fix its geometry — the preview itself
      // takes the render layout for the run (the export dialog covers it).
      // Restored by cancelActiveRun/the unmount cleanup via the ref, or by
      // this run's own finally; whichever runs first wins, so an overlapped
      // cancel-then-restart can never restore stale styles.
      if (useSnapdom) {
        const restoreElement = applyRenderLayoutToElement(
          previewElement,
          renderPlan
        );
        // The unscaled 1920x1080 frame overflows the editor pane; hide the
        // overflow on the preview's parent rather than letting it scroll.
        const layoutParent = previewElement.parentElement;
        const savedParentOverflow = layoutParent?.style.overflow;
        if (layoutParent) {
          layoutParent.style.overflow = "hidden";
        }
        let restored = false;
        restorePreviewLayout = () => {
          if (restored) return;
          restored = true;
          if (layoutParent) {
            layoutParent.style.overflow = savedParentOverflow ?? "";
          }
          restoreElement();
        };
        previewLayoutRestoreRef.current = restorePreviewLayout;
      }

      activeRun.phase = "capturing";
      setStatus("capturing");

      let lastFrame: Uint8Array | null = null;
      let consecutiveCaptureFailures = 0;
      const frameTimeEstimator = createFrameTimeEstimator();
      const createFrameCanvas = () => {
        const canvas = document.createElement("canvas");
        canvas.width = renderPlan.width;
        canvas.height = renderPlan.height;
        const context = canvas.getContext("2d");
        if (!context) {
          throw new Error("Could not get 2D context");
        }
        return { canvas, context };
      };
      let { canvas: frameCanvas, context: frameContext } = createFrameCanvas();

      // WebCodecs needs no JPEG bytes, so the repeat-last-frame fallback keeps
      // a pixel copy instead: lastGood mirrors the frame canvas after every
      // successful capture.
      const lastGood = mp4Encoder ? createFrameCanvas() : null;
      let hasLastGoodFrame = false;

      for (let frameIndex = 0; frameIndex < totalFrameCount; frameIndex++) {
        throwIfNotCurrent();
        framesAttempted = frameIndex + 1;
        const frameStartedAt = performance.now();

        const currentTime = frameIndex / outputFps;
        seekTo(Math.min(currentTime, totalDuration));

        // Scenes render from sceneTime, so a frame is ready once React has
        // committed and effects have run. snapdom was measured pixel-identical
        // with a single animation frame; html2canvas keeps the conservative
        // three. A fixed sleep here only added 100 ms to every frame.
        const rafWaits = useSnapdom ? 1 : 3;
        for (let i = 0; i < rafWaits; i++) {
          if (document.visibilityState === "visible") {
            // A fully occluded window can stop firing rAF while staying
            // "visible"; cap the wait so capture cannot hang silently.
            await Promise.race([
              new Promise((resolve) => requestAnimationFrame(resolve)),
              new Promise((resolve) => setTimeout(resolve, 1000)),
            ]);
          } else {
            // Hidden tabs genuinely cannot paint; keep the original
            // wait-for-paint behavior (the "Paused" UI covers it).
            await new Promise((resolve) => requestAnimationFrame(resolve));
          }
          throwIfNotCurrent();
        }

        // React or a resize can rewrite the preview's inline styles between
        // frames; re-assert the render layout only when it drifted.
        if (useSnapdom) {
          ensureRenderLayout(previewElement, renderPlan);
        }

        try {
          // html2canvas reuses this exact-size canvas. Resetting the transform
          // is required because the renderer leaves its scale/translate behind.
          frameContext.setTransform(1, 0, 0, 1, 0, 0);
          frameContext.clearRect(0, 0, renderPlan.width, renderPlan.height);

          const captured = await withTimeout(
            (async () => {
              let capturedCanvas: HTMLCanvasElement;
              if (snapdom) {
                capturedCanvas = await snapdom.toCanvas(previewElement, {
                  canvas: frameCanvas,
                  width: renderPlan.width,
                  height: renderPlan.height,
                  dpr: 1,
                  backgroundColor: "#000000",
                  engine: "svg",
                  // "soft" keeps snapdom's resource/font cache warm while
                  // still rebuilding the captured clone every frame.
                  // "disabled" revalidates every web font per frame (3,839
                  // woff2 requests vs 62 on one 983-frame production
                  // export, 63.9s vs 45.7s); min frame PSNR between the two
                  // outputs was 65.06 dB — no stale frames.
                  cache: "soft",
                });
              } else {
                capturedCanvas = await html2canvas!(previewElement, {
                  canvas: frameCanvas,
                  backgroundColor: "#000000",
                  scale: renderPlan.captureScale,
                  logging: false,
                  useCORS: true,
                  allowTaint: true,
                  removeContainer: true,
                  imageTimeout: CAPTURE_IMAGE_TIMEOUT_MS,
                  width: renderPlan.layoutWidth,
                  height: renderPlan.layoutHeight,
                  windowWidth: renderPlan.layoutWidth,
                  windowHeight: Math.ceil(renderPlan.layoutHeight),
                  scrollX: 0,
                  scrollY: 0,
                  // Cloning the whole editor page is wasted work; keep only
                  // the preview subtree, its ancestors and document styles.
                  // (~30% faster, pixel-identical.)
                  // NOTE: on this fallback path a `filter: drop-shadow` under
                  // a camera transform still rasterizes through a composited
                  // 1x surface and blurs zoomed text; snapdom avoids it.
                  ignoreElements: (el: Element) =>
                    !(
                      previewElement.contains(el) ||
                      el.contains(previewElement) ||
                      el.closest("head") ||
                      el.tagName === "STYLE" ||
                      el.tagName === "LINK"
                    ),
                  onclone: (clonedDoc, clonedElement) => {
                    const applied = applyRenderLayoutToClone({
                      clonedDoc,
                      clonedElement: clonedElement as HTMLElement | null,
                      renderPlan,
                    });

                    if (!applied) {
                      throw new Error("Scene preview missing in export clone");
                    }
                  },
                });
              }
              throwIfNotCurrent();

              // The watchdog covers only the rasterize. On the WebCodecs path
              // the canvas itself is the frame; JPEG encoding only exists for
              // the ffmpeg image-sequence input.
              if (mp4Encoder) return capturedCanvas;

              return new Promise<Blob>((resolve, reject) => {
                capturedCanvas.toBlob(
                  (b) => {
                    if (b) resolve(b);
                    else reject(new Error("Failed to create frame blob"));
                  },
                  renderPlan.frameMimeType,
                  renderPlan.frameQuality
                );
              });
            })(),
            FRAME_CAPTURE_TIMEOUT_MS,
            () => new FrameCaptureTimeoutError()
          );
          throwIfNotCurrent();

          if (mp4Encoder) {
            // addFrame snapshots the canvas synchronously, so frameCanvas can
            // be redrawn on the next iteration. The await is the encoder's
            // backpressure signal; cap it so a wedged encoder fails over to
            // the compatibility path instead of hanging the run.
            await withTimeout(
              mp4Encoder.addFrame(captured as HTMLCanvasElement, frameIndex),
              30_000,
              () =>
                new WebCodecsEncoderError(
                  "WebCodecs H.264 encoder stopped responding",
                  webCodecsConfig?.codec ?? "unknown"
                )
            );
            throwIfNotCurrent();
            lastGood?.context.drawImage(
              captured as HTMLCanvasElement,
              0,
              0
            );
            hasLastGoodFrame = true;
          } else if (captured instanceof Blob) {
            const arrayBuffer = await captured.arrayBuffer();
            const frameData = new Uint8Array(arrayBuffer);
            // writeFile transfers (and therefore empties) frameData.buffer.
            // Keep an independent copy for the repeat-last-frame fallback.
            const fallbackFrame = copyFrameData(frameData);
            const fileName = getFrameFileName(
              frameIndex,
              renderPlan.frameExtension
            );
            await ffmpeg.writeFile(
              `${frameDirectory}/${fileName}`,
              frameData,
              { signal: controller.signal }
            );
            lastFrame = fallbackFrame;
          }
          consecutiveCaptureFailures = 0;
        } catch (error) {
          if (!isCurrentRun()) {
            throw new RenderCancelledError();
          }

          // Encoder failures are not capture faults; no frame fallback can
          // recover a dead encoder, so surface them to the run-level catch.
          if (error instanceof WebCodecsEncoderError) {
            throw error;
          }

          // A timed-out html2canvas may still be drawing into the canvas it
          // was given. Give the next frame a fresh canvas so the orphaned
          // work cannot corrupt it.
          if (error instanceof FrameCaptureTimeoutError) {
            const fresh = createFrameCanvas();
            frameCanvas = fresh.canvas;
            frameContext = fresh.context;
          }

          consecutiveCaptureFailures += 1;
          console.error(`Failed to capture frame ${frameIndex}:`, error);
          if (
            consecutiveCaptureFailures >= MAX_CONSECUTIVE_FRAME_CAPTURE_FAILURES
          ) {
            const repeatedError = createRepeatedFrameCaptureError(
              state.scenes,
              frameIndex,
              outputFps,
            );
            if (useSnapdom) {
              throw new FrameCaptureError(
                repeatedError.message,
                error instanceof Error ? error.message : String(error)
              );
            }
            throw repeatedError;
          }
          // FFmpeg's image sequence input stops at the first missing file, so a
          // gap would silently cut the video short — and WebCodecs requires a
          // complete, ordered sequence. Repeat the previous frame for an
          // isolated/transient capture fault only; the consecutive failure
          // ceiling above prevents this recovery path from hiding a
          // persistently broken scene.
          const firstFrameError = () => {
            const message = "Could not capture the first frame";
            return useSnapdom
              ? new FrameCaptureError(
                  message,
                  error instanceof Error ? error.message : String(error)
                )
              : new Error(message);
          };
          if (mp4Encoder) {
            if (!hasLastGoodFrame || !lastGood) {
              throw firstFrameError();
            }
            await withTimeout(
              mp4Encoder.addFrame(lastGood.canvas, frameIndex),
              30_000,
              () =>
                new WebCodecsEncoderError(
                  "WebCodecs H.264 encoder stopped responding",
                  webCodecsConfig?.codec ?? "unknown"
                )
            );
          } else {
            if (!lastFrame) {
              throw firstFrameError();
            }
            const fileName = getFrameFileName(
              frameIndex,
              renderPlan.frameExtension
            );
            // Copy again: writeFile would otherwise neuter lastFrame on the
            // first fallback write and every later fallback would be empty.
            await ffmpeg.writeFile(
              `${frameDirectory}/${fileName}`,
              copyFrameData(lastFrame),
              { signal: controller.signal }
            );
          }
        }

        throwIfNotCurrent();
        frameTimeEstimator.addFrame(performance.now() - frameStartedAt);
        setCurrentFrame(frameIndex + 1);
        setProgress(Math.round(((frameIndex + 1) / totalFrameCount) * 100));
        const remainingMs = frameTimeEstimator.estimateRemainingMs(
          totalFrameCount - (frameIndex + 1)
        );
        setCaptureEta(remainingMs === null ? null : formatEta(remainingMs));
      }

      throwIfNotCurrent();
      activeRun.phase = "encoding";
      setStatus("encoding");
      // WebCodecs encodes during capture, so only the flush remains: jump the
      // bar to 99 until the finalize/remux work resolves to 100.
      setProgress(mp4Encoder ? 99 : 0);
      encodeStartedAtRef.current = Date.now();
      setEncodeElapsedSec(0);

      let outputBlob: Blob;
      let nextOutputFileName: string;
      const inputPattern = `${frameDirectory}/${renderPlan.inputPattern}`;

      const execFfmpeg = async (
        args: string[],
        description: string,
        mapProgressPercent?: (encodePercent: number) => number
      ) => {
        // Subscribed only for the duration of the exec call so a cancelled or
        // finished run leaves no listener behind on the reused ffmpeg worker.
        const handleProgress = ({ time }: { progress: number; time: number }) => {
          if (!isCurrentRun()) return;
          const percent = computeEncodeProgressPercent(time, totalDuration);
          setProgress(mapProgressPercent ? mapProgressPercent(percent) : percent);
        };
        ffmpeg.on("progress", handleProgress);
        activeRun.ffmpegBusy = true;
        try {
          const exitCode = await ffmpeg.exec(args, -1, {
            signal: controller.signal,
          });
          throwIfNotCurrent();
          if (exitCode !== 0) {
            throw new Error(`${description} failed with exit code ${exitCode}`);
          }
        } finally {
          activeRun.ffmpegBusy = false;
          ffmpeg.off("progress", handleProgress);
        }
      };

      if (mp4Encoder) {
        // Encoding happened alongside capture; finalize is only the encoder
        // flush plus the muxer's fast-start moov write.
        const mp4Bytes = await mp4Encoder.finalize();
        throwIfNotCurrent();

        if (music && !webCodecsAudioPath) {
          // Remux fallback (no AAC encoder in this browser): stream-copy the
          // encoded H.264 and let ffmpeg.wasm build the AAC track with the
          // same filter graph as the libx264 path.
          await ffmpeg.writeFile(artifactNames.webcodecsVideoFileName, mp4Bytes, {
            signal: controller.signal,
          });
          throwIfNotCurrent();
          setProgress(0);
          await execFfmpeg(
            buildWebCodecsMusicRemuxArgs({
              videoPath: artifactNames.webcodecsVideoFileName,
              musicPath: artifactNames.musicFileName,
              music,
              totalDuration,
              outputPath: artifactNames.outputFileName,
            }),
            "Music mux"
          );
          const remuxedData = await ffmpeg.readFile(
            artifactNames.outputFileName,
            "binary",
            { signal: controller.signal }
          );
          throwIfNotCurrent();
          outputBlob = new Blob([remuxedData as BlobPart], {
            type: "video/mp4",
          });
        } else {
          outputBlob = new Blob([mp4Bytes as BlobPart], { type: "video/mp4" });
        }
        nextOutputFileName = "video.mp4";
      } else if (format === "gif") {
        // Reduce FPS for GIF to keep file size small (max 10fps for GIFs)
        const gifFps = Math.min(outputFps, 10);

        // Generate palette first for better compression
        const paletteArgs = [
          "-v",
          "error",
          "-framerate",
          String(outputFps),
          "-i",
          inputPattern,
          "-vf",
          `fps=${gifFps},palettegen=max_colors=64`,
          "-y",
          artifactNames.paletteFileName,
        ];

        // Two-pass encode: palette generation covers 0–30%, the actual GIF
        // encode covers 30–100%.
        await execFfmpeg(
          paletteArgs,
          "GIF palette generation",
          (percent) => Math.floor(percent * 0.3)
        );

        // Encode GIF using the palette with aggressive dithering
        const gifArgs = [
          "-v",
          "error",
          "-framerate",
          String(outputFps),
          "-i",
          inputPattern,
          "-i",
          artifactNames.paletteFileName,
          "-lavfi",
          `fps=${gifFps}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=2`,
          "-loop",
          "0",
          "-y",
          artifactNames.outputFileName,
        ];

        await execFfmpeg(gifArgs, "GIF encoding", (percent) =>
          Math.min(99, 30 + Math.floor(percent * 0.7))
        );
        const gifData = await ffmpeg.readFile(
          artifactNames.outputFileName,
          "binary",
          {
            signal: controller.signal,
          }
        );
        throwIfNotCurrent();
        outputBlob = new Blob([gifData as BlobPart], { type: "image/gif" });
        nextOutputFileName = "video.gif";
      } else {
        // MP4 is used for mp4, reels and shorts. The dimensions in
        // renderPlan already encode the selected aspect ratio. There is
        // deliberately no -vf subtitles branch: burned captions are already
        // part of the captured frames, so encoding stays identical with
        // burn-in on or off.
        const mp4Args = [
          "-v",
          "error",
          "-framerate",
          String(outputFps),
          "-i",
          inputPattern,
          ...(music ? buildMusicInputArgs(music, artifactNames.musicFileName) : []),
          ...(music
            ? buildMusicOutputArgs(buildMusicAudioFilter(music, totalDuration))
            : []),
          "-c:v",
          "libx264",
          "-preset",
          params.preset,
          "-crf",
          String(params.crf),
          "-pix_fmt",
          "yuv420p",
          "-t",
          totalDuration.toFixed(3),
          artifactNames.outputFileName,
        ];

        await execFfmpeg(mp4Args, "MP4 encoding");
        const mp4Data = await ffmpeg.readFile(
          artifactNames.outputFileName,
          "binary",
          {
            signal: controller.signal,
          }
        );
        throwIfNotCurrent();
        outputBlob = new Blob([mp4Data as BlobPart], { type: "video/mp4" });
        nextOutputFileName = "video.mp4";
      }

      throwIfNotCurrent();
      if (hasCaptions) {
        const srtUrl = URL.createObjectURL(
          new Blob([captionSidecars.srt], { type: "application/x-subrip" })
        );
        const vttUrl = URL.createObjectURL(
          new Blob([captionSidecars.vtt], { type: "text/vtt" })
        );
        if (!isCurrentRun()) {
          URL.revokeObjectURL(srtUrl);
          URL.revokeObjectURL(vttUrl);
          throw new RenderCancelledError();
        }
        replaceCaptionUrls({ srt: srtUrl, vtt: vttUrl });
      }

      const objectUrl = URL.createObjectURL(outputBlob);
      if (!isCurrentRun()) {
        URL.revokeObjectURL(objectUrl);
        throw new RenderCancelledError();
      }

      replacePreviewUrl(objectUrl);
      setOutputFileName(nextOutputFileName);
      setProgress(100);
      setStatus("complete");
      trackExportEvent(EXPORT_EVENT_NAMES.finished, exportEventProperties);
      toast.success(`${format.toUpperCase()} exported successfully!`);
    } catch (err) {
      const wasCancelled =
        isCancellationError(err) ||
        controller.signal.aborted ||
        !runTracker.isCurrent(generation);

      // Cancellation is a distinct user action, never a failure. The phase
      // is safe metadata: a fixed enum of pipeline stage names.
      if (wasCancelled) {
        trackExportEvent(EXPORT_EVENT_NAMES.cancelled, {
          ...exportEventProperties,
          phase: activeRun.phase,
        });
      } else {
        trackExportEvent(EXPORT_EVENT_NAMES.failed, {
          ...exportEventProperties,
          phase: activeRun.phase,
        });
        // A capture or hardware-encoder failure gets one automatic retry on
        // the compatibility path: the flag flips below, the retry then runs
        // a fresh render. Anything else (and the retry itself) shows the
        // error as before.
        const canAutoRetry =
          !options?.autoRetry &&
          mountedRef.current &&
          ((useSnapdom && err instanceof FrameCaptureError) ||
            (mp4Encoder !== null && err instanceof WebCodecsEncoderError));

        let message =
          err instanceof Error ? err.message : "Failed to render video";
        if (useSnapdom && err instanceof FrameCaptureError) {
          // Capture itself failed: remember it so the retry (or a manual
          // Try Again) uses the html2canvas compatibility renderer.
          disableSnapdomCapture();
          if (canAutoRetry) {
            toast.info("Switching to the compatibility renderer.");
          } else {
            message = `Frame capture failed in this browser (${err.detail}). Try Again will use the compatibility renderer.`;
          }
        } else if (mp4Encoder && err instanceof WebCodecsEncoderError) {
          disableWebCodecsExport();
          if (canAutoRetry) {
            toast.info(
              "Hardware encoding isn't available here — switching to the compatibility encoder."
            );
          } else {
            message = `Hardware video encoding failed in this browser (${err.message}). Try Again will use the compatibility encoder.`;
          }
        }
        if (canAutoRetry) {
          // Start the retry only after this run's finally has cleaned up
          // (activeRunRef cleared, preview layout restored).
          setTimeout(() => {
            if (mountedRef.current && !activeRunRef.current) {
              void render({ autoRetry: true });
            }
          }, 0);
        } else {
          setErrorMessage(message);
          setStatus("error");
          toast.error(message);
        }
        console.error("Failed to render video:", err);
      }
    } finally {
      if (activeRunRef.current === activeRun) {
        activeRunRef.current = null;
      }

      // Put the live preview back before anything else that repaints. A
      // later run may already own the ref, so only clear it when it still
      // points at this run's restore.
      restorePreviewLayout?.();
      if (previewLayoutRestoreRef.current === restorePreviewLayout) {
        previewLayoutRestoreRef.current = null;
      }

      // The overlay must never outlive its capture run: reference-matched
      // cleanup means a cancelled run cannot clear a newer run's state.
      endExportCaptionBurn(captionSidecars.cues);

      // Idempotent and safe whether finalize completed, failed, or the run
      // was cancelled mid-capture.
      mp4Encoder?.close();

      // Frames, palettes, and encoded outputs are all generation-specific,
      // so this asynchronous cleanup cannot delete artifacts belonging to a
      // newer render. If the worker was terminated the MEMFS is already gone;
      // errors are ignored.
      const directoryToClean = frameDirectory;
      const frameCountToClean = framesAttempted;
      const ffmpegToClean = activeRun.ffmpeg;
      if ((directoryToClean || mp4Encoder) && ffmpegToClean?.loaded) {
        void (async () => {
          if (directoryToClean) {
            for (let frameIndex = 0; frameIndex < frameCountToClean; frameIndex++) {
              try {
                await ffmpegToClean.deleteFile(
                  `${directoryToClean}/${getFrameFileName(frameIndex, frameExtension)}`
                );
              } catch {
                // Ignore missing files and cleanup races.
              }
            }
          }
          try {
            await ffmpegToClean.deleteFile(artifactNames.paletteFileName);
          } catch {}
          try {
            await ffmpegToClean.deleteFile(artifactNames.outputFileName);
          } catch {}
          try {
            await ffmpegToClean.deleteFile(artifactNames.musicFileName);
          } catch {}
          try {
            await ffmpegToClean.deleteFile(artifactNames.webcodecsVideoFileName);
          } catch {}
          if (directoryToClean) {
            try {
              await ffmpegToClean.deleteDir(directoryToClean);
            } catch {}
          }
        })();
      }
    }
  };

  // Render button when idle
  if (status === "idle") {
    return (
      <div className="space-y-2">
        <Button
          onClick={() => render()}
          disabled={!exportValidation.valid}
          className="w-full gap-2 bg-accent hover:bg-accent-deep text-foreground"
        >
          <Film className="w-4 h-4" />
          Start Rendering
        </Button>
        <p className="text-xs text-muted-foreground text-center">
          Keep this tab visible while exporting; frame capture uses browser
          animation frames and stalls in a background tab.
        </p>
        {!exportValidation.valid && exportValidation.reason && (
          <p role="alert" className="text-xs text-warning text-center">
            {exportValidation.reason}
          </p>
        )}
      </div>
    );
  }

  // Capturing/Encoding progress
  if (
    status === "preparing" ||
    status === "capturing" ||
    status === "encoding"
  ) {
    return (
      <div className="py-6 space-y-6">
        <div className="flex flex-col items-center gap-4">
          <div className="relative">
            <div className="w-16 h-16 rounded-full bg-accent-soft flex items-center justify-center">
              <Loader2 className="w-8 h-8 text-accent animate-spin" />
            </div>
          </div>
          <div className="text-center">
            <p className="text-foreground font-medium">
              {status === "preparing" &&
                (ffmpegLoading
                  ? "Preparing… · Loading compatibility encoder"
                  : "Preparing...")}
              {status === "capturing" && "Capturing frames..."}
              {status === "encoding" && "Encoding video..."}
            </p>
            <p className="text-sm text-muted-foreground mt-1">
              {hiddenPaused &&
                status !== "encoding" &&
                getBackgroundTabPauseMessage("hidden")}
              {!hiddenPaused && status === "capturing" &&
                `Frame ${currentFrame}/${totalFrames}` +
                  (captureEta ? ` · ~${captureEta} remaining` : "")}
              {status === "encoding" &&
                `Encoding… ${progress}%` +
                  ` · ${formatEta(encodeElapsedSec * 1000)} elapsed` +
                  (progress >= 3
                    ? ` · ~${formatEta(
                        (encodeElapsedSec * 1000 * (100 - progress)) / progress
                      )} remaining`
                    : "")}
            </p>
          </div>
        </div>

        <div className="space-y-2">
          <Progress value={progress} className="h-2 bg-panel-raised" />
          <p className="text-xs text-muted-foreground text-center">{progress}%</p>
          <p className="text-xs text-muted-foreground text-center">
            Keep this tab visible until encoding finishes.
          </p>
        </div>

        <Button
          onClick={handleReset}
          variant="outline"
          className="w-full border-border text-foreground hover:bg-surface bg-transparent"
        >
          Cancel
        </Button>
      </div>
    );
  }

  // Complete state
  if (status === "complete" && previewUrl) {
    return (
      <div className="py-6 space-y-6">
        <div className="flex flex-col items-center gap-4">
          <div className="w-16 h-16 rounded-full bg-green-500/10 flex items-center justify-center">
            <CheckCircle2 className="w-8 h-8 text-green-400" />
          </div>
          <div className="text-center">
            <p className="text-foreground font-medium">Export Complete!</p>
            <p className="text-sm text-muted-foreground mt-1">
              Your video is ready to download
            </p>
            {musicSkippedReason && (
              <p className="text-sm text-warning mt-1">
                Exported without music: {musicSkippedReason}
              </p>
            )}
          </div>
        </div>

        {/* Preview based on format */}
        <div className="rounded-lg overflow-hidden border border-border">
          {exportSettings.format === "gif" ? (
            <img
              src={previewUrl}
              alt="GIF Preview"
              className="w-full"
              style={{ maxHeight: "300px" }}
            />
          ) : (
            <video
              src={previewUrl}
              controls
              className="w-full"
              style={{ maxHeight: "300px" }}
            />
          )}
        </div>

        <div className="flex gap-3">
          <Button
            asChild
            className="flex-1 gap-2 bg-accent hover:bg-accent-deep text-foreground"
          >
            <a href={previewUrl} download={outputFileName}>
              <Download className="w-4 h-4" />
              Download {exportSettings.format === "gif" ? "GIF" : "Video"}
            </a>
          </Button>
          <Button
            onClick={handleReset}
            variant="outline"
            className="border-border text-foreground hover:bg-surface bg-transparent"
          >
            <X className="w-4 h-4" />
          </Button>
        </div>

        {captionUrls && (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground text-center">
              Caption sidecars generated from text scenes
            </p>
            <div className="flex gap-3">
              <Button
                asChild
                variant="outline"
                className="flex-1 border-border text-foreground hover:bg-surface bg-transparent"
              >
                <a href={captionUrls.srt} download="video.srt">
                  <Download className="w-4 h-4" />
                  SRT
                </a>
              </Button>
              <Button
                asChild
                variant="outline"
                className="flex-1 border-border text-foreground hover:bg-surface bg-transparent"
              >
                <a href={captionUrls.vtt} download="video.vtt">
                  <Download className="w-4 h-4" />
                  VTT
                </a>
              </Button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Error state
  if (status === "error") {
    return (
      <div className="py-6 space-y-6">
        <div className="flex flex-col items-center gap-4">
          <div className="w-16 h-16 rounded-full bg-destructive-soft flex items-center justify-center">
            <AlertCircle className="w-8 h-8 text-destructive" />
          </div>
          <div className="text-center">
            <p className="text-foreground font-medium">Export Failed</p>
            <p className="text-sm text-destructive mt-1">{errorMessage}</p>
          </div>
        </div>

        <Button
          onClick={handleReset}
          className="w-full bg-panel-raised hover:bg-surface text-foreground"
        >
          Try Again
        </Button>
      </div>
    );
  }

  return null;
}
