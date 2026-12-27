import { existsSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"

import { PNG } from "pngjs"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { main } from "../../src/cli-main.js"
import { renderFrames, renderVideo } from "../../src/render.js"

const integration = describe.skipIf(process.env.MV_SKIP_INTEGRATION === "1")

const RED_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="1600" height="900" fill="#ff0000"/></svg>'

function centerPixel(png: Buffer) {
  const image = PNG.sync.read(png)
  const offset = (image.width * Math.floor(image.height / 2) + Math.floor(image.width / 2)) * 4
  return [...image.data.subarray(offset, offset + 3)]
}

function imageScene(src: string) {
  return `!scene\n!duration 2\n!background #000000\n!image src:${src} fit:cover\n`
}

integration("scene images", () => {
  let server: Server
  let origin: string

  beforeAll(async () => {
    server = createServer((request, response) => {
      if (request.url?.startsWith("/missing")) {
        response.writeHead(404).end()
        return
      }
      setTimeout(() => {
        response.writeHead(200, { "content-type": "image/svg+xml" }).end(RED_SVG)
      }, request.url?.startsWith("/slow") ? 1_500 : 0)
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve))
  })

  it("captures a slow image, in the first scene and in a later one", async () => {
    const result = await renderFrames({
      markdown: `${imageScene(`${origin}/slow-a.svg`)}\n---\n\n${imageScene(`${origin}/slow-b.svg`)}`,
      times: [1, 3],
      resolution: "480p",
    })

    expect(result.frames.map((frame) => centerPixel(frame.png))).toEqual([
      [255, 0, 0],
      [255, 0, 0],
    ])
    expect(result.imageFailures).toEqual([])
  }, 60_000)

  it("reports a missing image instead of silently rendering a blank scene", async () => {
    const src = `${origin}/missing.svg`
    const result = await renderFrames({
      markdown: imageScene(src),
      times: [0.5, 1],
      resolution: "480p",
    })

    expect(result.imageFailures).toEqual([{ src, reason: "failed" }])
  }, 60_000)

  it("stops a video at the first missing image when asked to, leaving no output", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mv-strict-image-"))
    const src = `${origin}/missing.svg`
    let framesCaptured = 0
    try {
      await expect(
        renderVideo({
          markdown: imageScene(src),
          outputPath: "out.mp4",
          cwd: dir,
          resolution: "480p",
          failOnImageError: true,
          onProgress: (progress) => {
            if (progress.phase === "capturing") framesCaptured += 1
          },
        }),
      ).rejects.toThrow(`Image could not be loaded: ${src}`)
      expect(framesCaptured).toBe(0)
      expect(existsSync(path.join(dir, "out.mp4"))).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it("still renders a script with errors by default, after reporting them", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true)
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true)
    try {
      const code = await main([
        "preview", "--markdown", "!scene\n!duration 1\n!txt\nhi\n",
        "--times", "0", "--resolution", "480p", "--json",
      ])
      expect(code).toBe(0)
      expect(String(stderr.mock.calls[0]?.[0])).toContain('<script>:3: error: Unknown directive "!txt"')
      expect(JSON.parse(String(stdout.mock.calls[0]?.[0])).frames).toHaveLength(1)
    } finally {
      stdout.mockRestore()
      stderr.mockRestore()
    }
  }, 60_000)

  it("warns on stderr and says when the network policy blocked the image", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true)
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true)
    let code: number
    let errorOutput: string
    try {
      code = await main([
        "preview",
        "--markdown",
        imageScene(`${origin}/fast.svg`),
        "--times",
        "1",
        "--resolution",
        "480p",
        "--json",
        "--deny-remote-network",
      ])
      errorOutput = stderr.mock.calls.map((call) => String(call[0])).join("")
    } finally {
      stdout.mockRestore()
      stderr.mockRestore()
    }

    expect(code).toBe(0)
    expect(errorOutput).toBe(
      `Warning: image could not be loaded: ${origin}/fast.svg (blocked by --deny-remote-network)\n`,
    )
  }, 60_000)

  it("loads images beside the script in render, preview and diff", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mv-local-image-"))
    const cwd = process.cwd()
    const output: string[] = []
    const errors: string[] = []
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation((text) => Boolean(output.push(String(text))))
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation((text) => Boolean(errors.push(String(text))))
    try {
      await mkdir(path.join(root, "docs"))
      await writeFile(path.join(root, "docs", "shot.svg"), RED_SVG)
      await writeFile(path.join(root, "docs", "video.md"), imageScene("./shot.svg"))
      await writeFile(path.join(root, "docs", "outside.md"), imageScene("../../../etc/shot.svg"))
      process.chdir(root)

      const size = ["--resolution", "480p"]
      expect(await main(["preview", "docs/video.md", "--times", "1", "--json", ...size])).toBe(0)
      const preview = JSON.parse(output.join("")) as { frames: Array<{ pngBase64: string }> }
      expect(centerPixel(Buffer.from(preview.frames[0]!.pngBase64, "base64"))).toEqual([255, 0, 0])

      output.length = 0
      expect(await main(["render", "docs/video.md", "-o", "out.mp4", "--strict", "--json", ...size])).toBe(0)
      expect(JSON.parse(output.join(""))).toMatchObject({ width: 854, totalFrames: 60, imageFailures: [] })
      expect((await readFile("out.mp4")).length).toBeGreaterThan(1_000)
      expect(await main(["diff", "docs/video.md", "docs/video.md", ...size])).toBe(0)
      expect(errors.join("")).not.toContain("Warning")

      expect(await main(["preview", "docs/outside.md", "--times", "1", "--json", ...size])).toBe(0)
      expect(errors.join("")).toContain("Warning: image could not be loaded: ../../../etc/shot.svg (")
    } finally {
      process.chdir(cwd)
      stdout.mockRestore()
      stderr.mockRestore()
      await rm(root, { recursive: true, force: true })
    }
  }, 60_000)

  it("keeps an existing video when a later scene's image is missing", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mv-strict-overwrite-"))
    try {
      await writeFile(path.join(dir, "out.mp4"), "the old video")
      await expect(
        renderVideo({
          markdown: `${imageScene(`${origin}/a.svg`)}\n---\n\n${imageScene(`${origin}/missing.svg`)}`,
          outputPath: "out.mp4",
          cwd: dir,
          resolution: "480p",
          overwrite: true,
          failOnImageError: true,
        }),
      ).rejects.toThrow(/missing\.svg/)
      expect(await readdir(dir)).toEqual(["out.mp4"])
      expect(await readFile(path.join(dir, "out.mp4"), "utf8")).toBe("the old video")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it("shows the first frame of an animated image at any time", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mv-gif-"))
    try {
      execFileSync("ffmpeg", [
        "-v", "error", "-f", "lavfi", "-i", "color=red:s=64x36:d=0.1:r=10",
        "-f", "lavfi", "-i", "color=blue:s=64x36:d=0.5:r=10",
        "-filter_complex", "[0][1]concat", path.join(dir, "a.gif"),
      ])
      const { frames } = await renderFrames({
        markdown: imageScene("./a.gif"), times: [0.8, 1, 1.2, 1.4, 1.6],
        resolution: "480p", cwd: dir, allowLocalImages: true,
      })
      for (const { png } of frames) {
        const [red, , blue] = centerPixel(png)
        expect(red).toBeGreaterThan(200)
        expect(blue).toBeLessThan(50)
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 60_000)

  // Root can read every file, so there is nothing to test.
  it.skipIf(process.getuid?.() === 0)("reports a local image that cannot be read", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mv-unreadable-"))
    try {
      await writeFile(path.join(dir, "a.svg"), RED_SVG)
      await chmod(path.join(dir, "a.svg"), 0)
      const result = await renderFrames({
        markdown: imageScene("./a.svg"), times: [1], resolution: "480p", cwd: dir, allowLocalImages: true,
      })
      expect(result.imageFailures).toMatchObject([{ reason: "failed" }])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it("does not read local files unless the caller allows it", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mv-no-local-"))
    try {
      await writeFile(path.join(root, "shot.svg"), RED_SVG)
      const result = await renderFrames({
        markdown: imageScene("./shot.svg"),
        times: [1],
        resolution: "480p",
        cwd: root,
      })
      expect(result.imageFailures).toEqual([{ src: "./shot.svg", reason: "failed" }])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 60_000)
})
