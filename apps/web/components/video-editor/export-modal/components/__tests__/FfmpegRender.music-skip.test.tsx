// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useVideoStore } from "@/lib/use-video-store";
import FfmpegRender from "../FfmpegRender";

const analyticsMock = vi.hoisted(() => ({
  trackExportEvent: vi.fn(),
}));

vi.mock("@/lib/analytics", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/analytics")>();
  return { ...actual, trackExportEvent: analyticsMock.trackExportEvent };
});

const toastMock = vi.hoisted(() => ({
  warning: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  success: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: toastMock }));

const snapdomMock = vi.hoisted(() => ({
  toCanvas: vi.fn(async (_el: unknown, opts: { canvas: unknown }) => {
    void _el;
    return Object.assign(opts.canvas as object, {
      toBlob: (callback: (blob: Blob | null) => void) =>
        callback(
          Object.assign(new Blob([new Uint8Array([1])]), {
            arrayBuffer: async () => new Uint8Array([1]).buffer,
          })
        ),
    });
  }),
}));

vi.mock("@zumer/snapdom", () => ({
  snapdom: { toCanvas: snapdomMock.toCanvas },
}));

const webcodecsMock = vi.hoisted(() => {
  class WebCodecsEncoderError extends Error {
    codec: string;
    constructor(message: string, codec = "avc1.640028") {
      super(message);
      this.name = "WebCodecsEncoderError";
      this.codec = codec;
    }
  }
  return {
    addFrame: vi.fn(async (_canvas: unknown, _frameIndex: number) => {
      void _canvas;
      void _frameIndex;
    }),
    finalize: vi.fn(async () => new Uint8Array([1, 2, 3])),
    close: vi.fn(),
    isSupported: vi.fn(() => true),
    selectConfig: vi.fn(async () => ({ codec: "avc1.640028" }) as never),
    createEncoder: vi.fn(),
    WebCodecsEncoderError,
  };
});

const audioMock = vi.hoisted(() => ({
  selectCodec: vi.fn(async () => "native" as "native" | "wasm" | null),
  renderBuffer: vi.fn(async () => ({ duration: 1 }) as unknown as AudioBuffer),
}));

vi.mock("@/components/video-editor/export-modal/utils/webcodecs-export", () => ({
  isWebCodecsExportSupported: webcodecsMock.isSupported,
  selectWebCodecsVideoConfig: webcodecsMock.selectConfig,
  createWebCodecsMp4Encoder: webcodecsMock.createEncoder,
  WebCodecsEncoderError: webcodecsMock.WebCodecsEncoderError,
}));

vi.mock("@/components/video-editor/export-modal/utils/webcodecs-audio", () => ({
  selectWebCodecsAudioCodec: audioMock.selectCodec,
  renderMusicAudioBuffer: audioMock.renderBuffer,
  WEBCODECS_AUDIO_BITRATE: 128000,
}));

const mediaMock = vi.hoisted(() => ({
  fetchMusic: vi.fn(async () => new Uint8Array([7])),
}));

vi.mock(
  "@/components/video-editor/export-modal/utils/export-media",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/video-editor/export-modal/utils/export-media")
      >();
    return {
      ...actual,
      fetchBrowserMusicData: mediaMock.fetchMusic,
    };
  }
);

vi.mock("html2canvas-pro", () => ({
  default: vi.fn(async () => ({
    toBlob: (callback: (blob: Blob | null) => void) =>
      callback(
        Object.assign(new Blob([new Uint8Array([1])]), {
          arrayBuffer: async () => new Uint8Array([1]).buffer,
        })
      ),
  })),
}));

vi.mock("@/lib/assets/asset-resolution", () => ({
  warmBrowserAssetSources: vi.fn(async () => {}),
}));

const originalMarkdown = useVideoStore.getState().markdown;

const MUSIC_DOC =
  "!music https://example.com/theme.mp3 volume:1 loop:true\n!scene\n!duration 0.2\n!text\nHi\n";

function createFfmpegMock() {
  return {
    loaded: true,
    on: vi.fn(),
    off: vi.fn(),
    exec: vi.fn(async (_args?: unknown[]) => {
      void _args;
      return 0;
    }),
    createDir: vi.fn(async () => true),
    writeFile: vi.fn(async (_path?: string, _data?: Uint8Array) => {
      void _path;
      void _data;
      return true;
    }),
    readFile: vi.fn(async () => new Uint8Array([1])),
    deleteFile: vi.fn(async () => true),
    deleteDir: vi.fn(async () => true),
    terminate: vi.fn(),
  };
}

function renderExport(
  ensureFFmpeg: () => Promise<unknown> = async () => createFfmpegMock()
) {
  const preview = document.createElement("div");
  preview.setAttribute("data-scene-preview", "true");
  document.body.appendChild(preview);
  render(<FfmpegRender ensureFFmpeg={ensureFFmpeg as never} />);
  return { preview };
}

function encoderOptions() {
  return webcodecsMock.createEncoder.mock.calls[0]?.[0] as {
    audio?: { buffer: AudioBuffer; bitrate: number };
  };
}

function finishedAudioSegment() {
  const finished = analyticsMock.trackExportEvent.mock.calls.find(
    ([name]) => name === "export_finished"
  );
  return (finished?.[1] as { settings?: string } | undefined)?.settings;
}

describe("FfmpegRender music failure continues without music", () => {
  beforeEach(() => {
    if (!document.fonts) {
      Object.defineProperty(document, "fonts", {
        configurable: true,
        value: { ready: Promise.resolve() },
      });
    }
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      setTransform: () => {},
      resetTransform: () => {},
      clearRect: () => {},
      drawImage: () => {},
    } as unknown as CanvasRenderingContext2D);
    URL.createObjectURL = vi.fn(() => "blob:preview");
    URL.revokeObjectURL = vi.fn();
    webcodecsMock.createEncoder.mockReturnValue({
      addFrame: webcodecsMock.addFrame,
      finalize: webcodecsMock.finalize,
      close: webcodecsMock.close,
    } as never);
  });

  afterEach(() => {
    cleanup();
    document.querySelectorAll("[data-scene-preview]").forEach((el) => el.remove());
    useVideoStore.getState().setMarkdown(originalMarkdown, false);
    webcodecsMock.addFrame.mockClear();
    webcodecsMock.createEncoder.mockClear();
    webcodecsMock.selectConfig.mockResolvedValue({ codec: "avc1.640028" } as never);
    webcodecsMock.isSupported.mockReturnValue(true);
    audioMock.selectCodec.mockClear();
    audioMock.selectCodec.mockResolvedValue("native");
    audioMock.renderBuffer.mockClear();
    mediaMock.fetchMusic.mockClear();
    mediaMock.fetchMusic.mockResolvedValue(new Uint8Array([7]));
    toastMock.warning.mockClear();
    toastMock.error.mockClear();
    analyticsMock.trackExportEvent.mockClear();
    sessionStorage.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("a 404 music fetch warns and exports without an audio track", async () => {
    mediaMock.fetchMusic.mockRejectedValueOnce(
      new Error("Music download failed with HTTP status 404")
    );
    useVideoStore.getState().setMarkdown(MUSIC_DOC, false);
    const ensureFFmpeg = vi.fn(async () => createFfmpegMock());
    renderExport(ensureFFmpeg);
    fireEvent.click(screen.getByText("Start Rendering"));

    await screen.findByText("Your video is ready to download", undefined, {
      timeout: 10_000,
    });
    await screen.findByText(
      "Exported without music: Music download failed with HTTP status 404"
    );
    expect(toastMock.warning).toHaveBeenCalledTimes(1);
    expect(toastMock.warning.mock.calls[0]?.[0]).toContain(
      "couldn't be loaded"
    );
    expect(encoderOptions().audio).toBeUndefined();
    expect(ensureFFmpeg).not.toHaveBeenCalled();
    expect(audioMock.renderBuffer).not.toHaveBeenCalled();
    expect(finishedAudioSegment()).toContain("/none");
  });

  it("a music fetch that never settles warns after 30s and exports anyway", async () => {
    vi.useFakeTimers();
    mediaMock.fetchMusic.mockImplementationOnce(
      () => new Promise(() => {})
    );
    useVideoStore.getState().setMarkdown(MUSIC_DOC, false);
    const ensureFFmpeg = vi.fn(async () => createFfmpegMock());
    renderExport(ensureFFmpeg);
    fireEvent.click(screen.getByText("Start Rendering"));

    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(31_000);
    await vi.advanceTimersByTimeAsync(10_000);
    vi.useRealTimers();

    await screen.findByText("Your video is ready to download", undefined, {
      timeout: 10_000,
    });
    await screen.findByText(/Exported without music: timed out after 30s/);
    expect(toastMock.warning).toHaveBeenCalledTimes(1);
    expect(encoderOptions().audio).toBeUndefined();
  });

  it("a decode failure warns and exports without an audio track", async () => {
    audioMock.renderBuffer.mockRejectedValueOnce(
      new Error("Unable to decode audio data")
    );
    useVideoStore.getState().setMarkdown(MUSIC_DOC, false);
    const ensureFFmpeg = vi.fn(async () => createFfmpegMock());
    renderExport(ensureFFmpeg);
    fireEvent.click(screen.getByText("Start Rendering"));

    await screen.findByText("Your video is ready to download", undefined, {
      timeout: 10_000,
    });
    await screen.findByText(
      "Exported without music: Unable to decode audio data"
    );
    expect(toastMock.warning).toHaveBeenCalledTimes(1);
    expect(encoderOptions().audio).toBeUndefined();
    expect(ensureFFmpeg).not.toHaveBeenCalled();
  });

  it("does not load ffmpeg just for music when the fetch fails on the remux path", async () => {
    audioMock.selectCodec.mockResolvedValue(null);
    mediaMock.fetchMusic.mockRejectedValueOnce(
      new Error("Music download failed with HTTP status 404")
    );
    useVideoStore.getState().setMarkdown(MUSIC_DOC, false);
    const ffmpeg = createFfmpegMock();
    const ensureFFmpeg = vi.fn(async () => ffmpeg);
    renderExport(ensureFFmpeg);
    fireEvent.click(screen.getByText("Start Rendering"));

    await screen.findByText("Your video is ready to download", undefined, {
      timeout: 10_000,
    });
    await screen.findByText(/Exported without music:/);
    // With no music left there is nothing to remux — WebCodecs alone carries
    // the run, so ensureFFmpeg must never have been called.
    expect(ensureFFmpeg).not.toHaveBeenCalled();
    expect(ffmpeg.exec).not.toHaveBeenCalled();
    expect(toastMock.warning).toHaveBeenCalledTimes(1);
  });

  it("on the legacy path a failed fetch keeps ffmpeg for encoding but skips the music write and filters", async () => {
    webcodecsMock.isSupported.mockReturnValue(false);
    mediaMock.fetchMusic.mockRejectedValueOnce(
      new Error("Music download failed with HTTP status 404")
    );
    useVideoStore.getState().setMarkdown(MUSIC_DOC, false);
    const ffmpeg = createFfmpegMock();
    const ensureFFmpeg = vi.fn(async () => ffmpeg);
    renderExport(ensureFFmpeg);
    fireEvent.click(screen.getByText("Start Rendering"));

    await screen.findByText("Your video is ready to download", undefined, {
      timeout: 10_000,
    });
    await screen.findByText(/Exported without music:/);
    expect(ensureFFmpeg).toHaveBeenCalledTimes(1);
    expect(ffmpeg.exec).toHaveBeenCalled();
    const writtenPaths = ffmpeg.writeFile.mock.calls.map(([p]) => String(p));
    expect(writtenPaths.some((p) => p.includes("music"))).toBe(false);
    const argv = (ffmpeg.exec.mock.calls[0]?.[0] ?? []).map(String);
    expect(argv).not.toContain("-stream_loop");
    expect(toastMock.warning).toHaveBeenCalledTimes(1);
  });

  it("cancel while music is loading returns to idle with no warning", async () => {
    const resolveRef: {
      current: ((value: unknown) => void) | null;
    } = {
      current: null,
    };
    mediaMock.fetchMusic.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRef.current = resolve as (value: unknown) => void;
        })
    );
    useVideoStore.getState().setMarkdown(MUSIC_DOC, false);
    renderExport();
    fireEvent.click(screen.getByText("Start Rendering"));
    await waitFor(() => expect(mediaMock.fetchMusic).toHaveBeenCalled());

    fireEvent.click(screen.getByText("Cancel"));
    await screen.findByText("Start Rendering");
    resolveRef.current?.(new Uint8Array([7]));
    await waitFor(() => expect(toastMock.warning).not.toHaveBeenCalled());
  });
});
