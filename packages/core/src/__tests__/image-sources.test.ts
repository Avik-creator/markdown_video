import { describe, expect, it } from "vitest"

import { collectImageSources, parseMarkdownFull } from "../index.js"

describe("collectImageSources", () => {
  it("finds images in scenes, mockups and layout panels once each", () => {
    const { scenes } = parseMarkdownFull(
      [
        "!scene\n!image src:./a.png",
        "!scene\n!mockup device:iphone src:./b.png",
        "!scene\n!layout split:horizontal\n!image src:./c.png\n!image src:./a.png",
        "!scene\n!text\nno image here",
      ].join("\n\n---\n\n"),
    )
    expect(collectImageSources(scenes)).toEqual(["./a.png", "./b.png", "./c.png"])
  })
})
