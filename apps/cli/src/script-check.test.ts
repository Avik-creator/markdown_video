import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { main } from "./cli-main.js"
import { checkScript, formatScriptProblems } from "./script-check.js"

const VALID = "!scene\n!duration 1\n!text\nhello\n"
const BROKEN = "!scene\n!duration 1\n!txt\nhello\n!transition wobble\n"

async function runCli(args: string[]) {
  const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true)
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true)
  const text = (spy: typeof stdout) => spy.mock.calls.map((call) => String(call[0])).join("")
  try {
    const outcome = await main(args).then(
      (code) => ({ code, error: null as Error | null }),
      (error: Error) => ({ code: null, error }),
    )
    return { ...outcome, stdout: text(stdout), stderr: text(stderr) }
  } finally {
    stdout.mockRestore()
    stderr.mockRestore()
  }
}

describe("script problems", () => {
  it("are listed in line order with the file name and suggestion", () => {
    expect(formatScriptProblems(checkScript(BROKEN), "demo.md")).toBe(
      'demo.md:3: error: Unknown directive "!txt". Did you mean "!text"?\n' +
        'demo.md:5: error: Scene 1: Invalid transition "wobble" (Valid transitions: fade, slide, wipe, zoom, magic, none)\n',
    )
  })

  it("are empty for a valid script", () => {
    expect(formatScriptProblems(checkScript(VALID), "demo.md")).toBe("")
  })
})

describe("validate command", () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "mv-validate-"))
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  it("exits 0 for a valid script", async () => {
    const result = await runCli(["validate", "--markdown", VALID])
    expect(result).toMatchObject({ code: 0, stderr: "", stdout: "Script is valid.\n" })
  })

  it("exits 1 and names the file and line of each error", async () => {
    const file = path.join(dir, "broken.md")
    await writeFile(file, BROKEN)
    const result = await runCli(["validate", file])
    expect(result.code).toBe(1)
    expect(result.stdout).toBe("")
    expect(result.stderr).toContain(`${file}:3: error: Unknown directive "!txt"`)
    expect(result.stderr).toContain(`${file}:5: error: `)
  })

  it("prints exactly one JSON object with --json", async () => {
    const result = await runCli(["validate", "--markdown", BROKEN, "--json"])
    expect(result.code).toBe(1)
    expect(result.stderr).toBe("")
    const payload = JSON.parse(result.stdout) as {
      valid: boolean
      errors: Array<{ line: number | null; message: string }>
      warnings: unknown[]
    }
    expect(payload.valid).toBe(false)
    expect(payload.errors.map((error) => error.line)).toEqual([3, 5])
    expect(payload.warnings).toEqual([])
  })

  it("rejects an empty script", async () => {
    const result = await runCli(["validate", "--markdown", "  "])
    expect(result.error?.message).toBe("Markdown input is empty.")
  })
})

describe("--strict", () => {
  it("stops render before any output is written", async () => {
    const output = path.join(tmpdir(), `mv-strict-${process.pid}.mp4`)
    const result = await runCli([
      "render", "--markdown", BROKEN, "-o", output, "--allow-outside-cwd", "--strict",
    ])
    expect(result.error?.message).toBe("The script has 2 errors, so nothing was rendered (--strict).")
    expect(result.stderr).toContain("<script>:3: error: ")
    expect(existsSync(output)).toBe(false)
  })

  it("stops preview too", async () => {
    const result = await runCli(["preview", "--markdown", BROKEN, "--json", "--strict"])
    expect(result.error?.message).toContain("2 errors")
    expect(result.stdout).toBe("")
  })
})
