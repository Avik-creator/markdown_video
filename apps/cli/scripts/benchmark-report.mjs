/** Pure helpers for scripts/benchmark.mjs, kept separate so they can be unit tested. */

export function median(values) {
  if (values.length === 0) throw new Error("median() needs at least one value.")
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2
}

export function parseRuns(value) {
  const runs = Number(value)
  if (!Number.isInteger(runs) || runs < 1 || runs > 20) {
    throw new Error(`Invalid --runs "${value}". Expected a whole number from 1 to 20.`)
  }
  return runs
}

export function parseResolutions(value, allowed) {
  const resolutions = [
    ...new Set(value.split(",").map((item) => item.trim()).filter(Boolean)),
  ]
  if (resolutions.length === 0) {
    throw new Error("--resolutions needs at least one value.")
  }
  for (const resolution of resolutions) {
    if (!allowed.includes(resolution)) {
      throw new Error(
        `Invalid resolution "${resolution}". Expected: ${allowed.join(", ")}.`,
      )
    }
  }
  return resolutions
}

/** Summarise repeated runs of one resolution. Every run renders the same frames. */
export function summarize(resolution, runs) {
  const seconds = runs.map((run) => run.elapsedSeconds)
  const medianSeconds = median(seconds)
  const { width, height, totalFrames, totalDuration, sizeBytes } = runs[0]
  return {
    resolution,
    width,
    height,
    runs: runs.length,
    totalFrames,
    videoSeconds: totalDuration,
    medianSeconds,
    minSeconds: Math.min(...seconds),
    maxSeconds: Math.max(...seconds),
    framesPerSecond: totalFrames / medianSeconds,
    secondsPerVideoSecond: medianSeconds / totalDuration,
    sizeBytes,
  }
}

export function formatMarkdownTable(summaries) {
  const rows = summaries.map((summary) => [
    `${summary.resolution} (${summary.width}×${summary.height})`,
    `${summary.medianSeconds.toFixed(1)}s`,
    `${summary.minSeconds.toFixed(1)}–${summary.maxSeconds.toFixed(1)}s`,
    summary.framesPerSecond.toFixed(1),
    `${summary.secondsPerVideoSecond.toFixed(1)}s`,
    `${(summary.sizeBytes / 1024 / 1024).toFixed(2)} MB`,
  ])
  return [
    ["Resolution", "Median", "Range", "Frames/s", "Per second of video", "File size"],
    ["---", "---:", "---:", "---:", "---:", "---:"],
    ...rows,
  ]
    .map((cells) => `| ${cells.join(" | ")} |`)
    .join("\n")
}
