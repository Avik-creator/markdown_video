export interface ImageLoadFailure {
  /** The source as rendered into the image element. */
  src: string;
  reason: "failed" | "timeout";
}

/** The part of HTMLImageElement the tracker needs. */
export interface SceneImage {
  getAttribute(name: string): string | null;
  decode(): Promise<void>;
}

export interface SceneImageTracker {
  /** Resolves once every image is ready to paint, has failed, or has timed out. */
  settle(images: Iterable<SceneImage>): Promise<void>;
  failures(): ImageLoadFailure[];
}

export const SCENE_IMAGE_TIMEOUT_MS = 15_000;

/**
 * Hold frame capture until scene images can be painted. Each element is waited
 * for once per source, so an unchanged image adds no work to later seeks, and a
 * source that already failed is never waited for again: an unreachable image
 * costs one timeout per document rather than one per frame.
 */
export function createSceneImageTracker({
  timeoutMs = SCENE_IMAGE_TIMEOUT_MS,
}: { timeoutMs?: number } = {}): SceneImageTracker {
  const readySources = new WeakMap<SceneImage, string>();
  const failures = new Map<string, ImageLoadFailure>();

  async function settleImage(image: SceneImage) {
    const src = image.getAttribute("src");
    if (!src || readySources.get(image) === src || failures.has(src)) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      image.decode().then(
        () => "ready" as const,
        () => "failed" as const
      ),
      new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), timeoutMs);
      }),
    ]);
    clearTimeout(timer);

    if (outcome === "ready") {
      readySources.set(image, src);
    } else {
      failures.set(src, { src, reason: outcome });
    }
  }

  return {
    async settle(images) {
      await Promise.all(Array.from(images, settleImage));
    },
    failures: () => [...failures.values()],
  };
}
