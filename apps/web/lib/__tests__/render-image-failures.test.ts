import { describe, expect, it } from "vitest";

import { describeImageFailures, imageFailuresSchema, parseImageFailuresHeader } from "@/lib/render-image-failures";

describe("render image failures", () => {
  it("round-trips the worker header, including non-ASCII sources", () => {
    const failures = [{ src: "https://example.com/ünï.png", reason: "failed" as const }];
    expect(parseImageFailuresHeader(encodeURIComponent(JSON.stringify(failures)))).toEqual(failures);
  });

  it("ignores a missing or unreadable header", () => {
    expect(parseImageFailuresHeader(null)).toEqual([]);
    expect(parseImageFailuresHeader("%E0%A4%A")).toEqual([]);
    expect(parseImageFailuresHeader("%7B%7D")).toEqual([]);
  });

  it("names each missing image and the way to fix it, within bounds", () => {
    expect(describeImageFailures([])).toBe("");
    const text = describeImageFailures(
      imageFailuresSchema.parse(
        Array.from({ length: 12 }, (_, index) => ({
          src: `https://example.com/${index}-${"x".repeat(500)}`,
          reason: "failed",
        }))
      )
    );
    expect(text).toContain("https://example.com/0-");
    expect(text).toContain("and 2 more");
    expect(text).toContain("data: URLs");
    expect(text.length).toBeLessThan(3_000);
  });
});
