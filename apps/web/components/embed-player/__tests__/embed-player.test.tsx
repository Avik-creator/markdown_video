// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { EmbedPlayer } from ".."

const MARKDOWN = "!scene\n!duration 1\n!text\nFirst\n\n---\n\n!scene\n!duration 1\n!text\nSecond\n"

let frames: FrameRequestCallback[]

/** Run the pending animation frames as if the clock read `now`. */
function frame(now: number) {
  act(() => frames.splice(0).forEach((callback) => callback(now)))
}

beforeEach(() => {
  frames = []
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback))
  vi.stubGlobal("cancelAnimationFrame", () => frames.splice(0))
  localStorage.clear()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe("EmbedPlayer", () => {
  it("plays through the scenes, stops at the end and replays from the start", () => {
    const { container } = render(<EmbedPlayer markdown={MARKDOWN} aspectRatio="16:9" />)
    expect(container.textContent).toContain("First")

    fireEvent.click(screen.getByRole("button", { name: "Play" }))
    for (let now = 0; now <= 1_200; now += 200) frame(now)
    expect(container.textContent).toContain("Second")

    for (let now = 1_400; now <= 2_400; now += 200) frame(now)
    expect(screen.getByRole("button", { name: "Play" })).toBeTruthy()
    expect(container.textContent).toContain("0:02 / 0:02")

    fireEvent.click(screen.getByRole("button", { name: "Play" }))
    expect(container.textContent).toContain("0:00 / 0:02")
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy()
  })

  it("seeks", () => {
    const { container } = render(<EmbedPlayer markdown={MARKDOWN} aspectRatio="16:9" />)
    fireEvent.change(screen.getByRole("slider"), { target: { value: "1.5" } })
    expect(container.textContent).toContain("Second")
  })

  it("leaves the visitor's saved project alone", () => {
    localStorage.setItem("markdown-video-storage", "saved")
    render(<EmbedPlayer markdown={MARKDOWN} aspectRatio="16:9" />)
    fireEvent.click(screen.getByRole("button", { name: "Play" }))
    frame(0)
    expect(localStorage.getItem("markdown-video-storage")).toBe("saved")
    expect(localStorage.length).toBe(1)
  })

  it("explains an empty document", () => {
    const { container } = render(<EmbedPlayer markdown="   " aspectRatio="16:9" />)
    expect(container.textContent).toContain("no scenes")
  })
})
