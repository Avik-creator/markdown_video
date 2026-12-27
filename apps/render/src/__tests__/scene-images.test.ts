import { describe, expect, it, vi } from "vitest";
import { createSceneImageTracker, type SceneImage } from "../scene-images";

function image(src: string, decode: () => Promise<void>): SceneImage {
  return { getAttribute: (name) => (name === "src" ? src : null), decode };
}

const never = () => new Promise<void>(() => undefined);

describe("scene image tracker", () => {
  it("does not settle until every image has decoded", async () => {
    let finishDecode: () => void = () => undefined;
    const pending = image("a.png", () => new Promise((resolve) => (finishDecode = resolve)));
    const tracker = createSceneImageTracker({ timeoutMs: 1_000 });

    let settled = false;
    const waiting = tracker.settle([pending]).then(() => (settled = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);

    finishDecode();
    await waiting;
    expect(tracker.failures()).toEqual([]);
  });

  it("reports an image that cannot be decoded once, however often it is shown", async () => {
    const tracker = createSceneImageTracker({ timeoutMs: 1_000 });
    const broken = () => image("missing.png", () => Promise.reject(new Error("EncodingError")));

    await tracker.settle([broken()]);
    await tracker.settle([broken()]);

    expect(tracker.failures()).toEqual([{ src: "missing.png", reason: "failed" }]);
  });

  it("gives up on a stalled image after the timeout and never waits for it again", async () => {
    const tracker = createSceneImageTracker({ timeoutMs: 20 });
    await tracker.settle([image("stalled.png", never)]);
    expect(tracker.failures()).toEqual([{ src: "stalled.png", reason: "timeout" }]);

    const decode = vi.fn(never);
    await tracker.settle([image("stalled.png", decode)]);
    expect(decode).not.toHaveBeenCalled();
  });

  it("waits again when a mounted element switches to another source", async () => {
    let src = "a.png";
    const decode = vi.fn(() => Promise.resolve());
    const element: SceneImage = { getAttribute: () => src, decode };
    const tracker = createSceneImageTracker({ timeoutMs: 1_000 });

    await tracker.settle([element]);
    await tracker.settle([element]);
    expect(decode).toHaveBeenCalledTimes(1);

    src = "b.png";
    await tracker.settle([element]);
    expect(decode).toHaveBeenCalledTimes(2);
  });
});
