import { describe, expect, it } from "vitest"

import {
  formatMarkdownTable,
  median,
  parseResolutions,
  parseRuns,
  summarize,
} from "./benchmark-report.mjs"

const run = (elapsedSeconds) => ({
  elapsedSeconds,
  width: 1920,
  height: 1080,
  totalFrames: 300,
  totalDuration: 10,
  sizeBytes: 2 * 1024 * 1024,
})

describe("median", () => {
  it("handles odd and even counts without mutating the input", () => {
    const values = [30, 4, 5]
    expect(median(values)).toBe(5)
    expect(values).toEqual([30, 4, 5])
    expect(median([1, 2, 3, 10])).toBe(2.5)
  })

  it("rejects an empty list", () => {
    expect(() => median([])).toThrow(/at least one/)
  })
})

describe("option parsing", () => {
  it("accepts whole run counts and rejects everything else", () => {
    expect(parseRuns("3")).toBe(3)
    for (const value of ["0", "-1", "1.5", "abc", "", "21"]) {
      expect(() => parseRuns(value)).toThrow(/--runs/)
    }
  })

  it("trims and deduplicates resolutions and rejects unknown ones", () => {
    const allowed = ["1080p", "4k"]
    expect(parseResolutions("1080p, 4k,1080p", allowed)).toEqual(["1080p", "4k"])
    expect(() => parseResolutions("8k", allowed)).toThrow(/8k/)
    expect(() => parseResolutions(" , ", allowed)).toThrow(/at least one/)
  })
})

describe("summarize", () => {
  it("derives throughput from the median run", () => {
    expect(summarize("1080p", [run(60), run(20), run(30)])).toMatchObject({
      runs: 3,
      medianSeconds: 30,
      minSeconds: 20,
      maxSeconds: 60,
      framesPerSecond: 10,
      secondsPerVideoSecond: 3,
    })
  })

  it("formats a markdown table", () => {
    expect(formatMarkdownTable([summarize("1080p", [run(30)])])).toContain(
      "| 1080p (1920×1080) | 30.0s | 30.0–30.0s | 10.0 | 3.0s | 2.00 MB |",
    )
  })
})
