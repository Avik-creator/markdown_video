import { describe, expect, it } from "vitest"
import { buildInlineShareLink, decodeShareMarkdownPayload } from "@markdown-video/core"

import { parseEmbedAspectRatio, toEmbedUrl } from "@/lib/embed-url"

describe("toEmbedUrl", () => {
  it("points stored projects at their player page", () => {
    expect(toEmbedUrl("https://example.com/editor?project=abcDEF123-_")).toBe("https://example.com/embed/abcDEF123-_")
  })

  it("keeps an inline document intact", () => {
    const markdown = "!scene\n!text\nHéllo + 1/2 = ½"
    const url = new URL(toEmbedUrl(buildInlineShareLink(markdown, "https://example.com"), "9:16"))
    expect(url.pathname).toBe("/embed")
    expect(url.searchParams.get("ratio")).toBe("9:16")
    expect(decodeShareMarkdownPayload(url.searchParams.get("md")!)).toMatchObject({ ok: true, markdown })
  })
})

describe("parseEmbedAspectRatio", () => {
  it("accepts known ratios and falls back otherwise", () => {
    expect(parseEmbedAspectRatio("9:16")).toBe("9:16")
    expect(parseEmbedAspectRatio("7:3")).toBe("16:9")
    expect(parseEmbedAspectRatio(undefined)).toBe("16:9")
  })
})
