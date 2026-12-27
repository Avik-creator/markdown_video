import type { Scene } from "./types.js";

/** Silence kept after the last word, so a scene does not cut off its speaker. */
export const NARRATION_TAIL_SECONDS = 0.3;

/**
 * Give scenes the measured length of their narration, by scene index, and
 * lengthen those it does not fit in. Every host that draws or times the
 * document has to apply the same lengths.
 */
export function applyNarrationDurations(
  scenes: readonly Scene[],
  durations: Readonly<Record<number, number>>
): Scene[] {
  return scenes.map((scene, index) => {
    const duration = durations[index];
    if (!scene.voice || duration === undefined || !(duration > 0)) return scene;
    // Whole milliseconds, the precision durations have in render arguments.
    const needed = Math.ceil((duration + NARRATION_TAIL_SECONDS) * 1000) / 1000;
    return {
      ...scene,
      duration: Math.max(scene.duration, needed),
      voice: { ...scene.voice, duration },
    };
  });
}
