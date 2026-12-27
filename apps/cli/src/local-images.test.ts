import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { prepareLocalImages } from "./local-images.js"

describe("prepareLocalImages", () => {
  let root: string
  let project: string

  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "mv-images-")))
    project = path.join(root, "project")
    await mkdir(path.join(project, "docs"), { recursive: true })
    await writeFile(path.join(project, "docs", "my shot.png"), "png")
    await writeFile(path.join(project, "logo.svg"), "svg")
    await writeFile(path.join(root, "secret.png"), "secret")
    await writeFile(path.join(project, "notes.txt"), "text")
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  const prepare = (sources: string[]) =>
    prepareLocalImages({ sources, baseDir: path.join(project, "docs"), cwd: project })

  it("resolves files beside the script and elsewhere in the working directory", async () => {
    const images = await prepare(["./my%20shot.png", "../logo.svg"])
    expect(images.problems.size).toBe(0)
    expect(images.files.get(images.urls["./my%20shot.png"]!)).toBe(path.join(project, "docs", "my shot.png"))
    expect(images.files.get(images.urls["../logo.svg"]!)).toBe(path.join(project, "logo.svg"))
  })

  it("accepts file names that start with two dots", async () => {
    await writeFile(path.join(project, "docs", "..shot.png"), "png")
    expect((await prepare(["./..shot.png"])).problems.size).toBe(0)
  })

  it("leaves URLs, data images and rooted paths alone", async () => {
    const images = await prepare(["https://example.com/a.png", "data:image/png;base64,AA", "/a.png", "//host/a.png"])
    expect(images).toEqual({ urls: {}, files: new Map(), problems: new Map() })
  })

  it("refuses to leave the allowed folders by path or by symlink", async () => {
    await symlink(path.join(root, "secret.png"), path.join(project, "docs", "link.png"))
    const images = await prepare(["../../secret.png", "%2e%2e/%2e%2e/secret.png", "link.png"])
    expect(images.files.size).toBe(0)
    expect([...images.problems.values()]).toEqual(
      Array(3).fill("outside the script's folder and the working directory"),
    )
  })

  it("refuses files that are not images, even through an image-named symlink", async () => {
    await symlink(path.join(project, "notes.txt"), path.join(project, "docs", "notes.png"))
    const images = await prepare(["../notes.txt", "notes.png", "missing.png"])
    expect(images.files.size).toBe(0)
    expect(images.problems.get("../notes.txt")).toBe("not a supported image type")
    expect(images.problems.get("notes.png")).toBe("not a supported image type")
    expect(images.problems.get("missing.png")).toBe("file not found")
  })
})
