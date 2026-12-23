#!/usr/bin/env node
// Times full renders (browser start, frame capture and encoding) with the built CLI.
// Usage: pnpm --filter markdown-video benchmark --resolutions 1080p,4k --runs 3
import { mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { cpus, platform, release, tmpdir, totalmem } from "node:os"
import path from "node:path"
import { performance } from "node:perf_hooks"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

import { RESOLUTION_VALUES, renderVideo } from "../dist/index.js"
import {
  formatMarkdownTable,
  parseResolutions,
  parseRuns,
  summarize,
} from "./benchmark-report.mjs"

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..")

async function main() {
  const { values } = parseArgs({
    // pnpm forwards a literal "--" when callers separate script arguments.
    args: process.argv.slice(2).filter((arg) => arg !== "--"),
    options: {
      input: { type: "string", default: path.join(repoRoot, "examples/launch.video.md") },
      resolutions: { type: "string", default: "1080p,4k" },
      runs: { type: "string", default: "3" },
      json: { type: "boolean", default: false },
    },
  })
  const runs = parseRuns(values.runs)
  const resolutions = parseResolutions(values.resolutions, RESOLUTION_VALUES)
  // pnpm runs package scripts from the package directory; INIT_CWD is where the
  // command was typed, which is what a relative --input should resolve against.
  const inputPath = path.resolve(process.env.INIT_CWD ?? process.cwd(), values.input)
  const markdown = await readFile(inputPath, "utf8")
  const tempDir = await mkdtemp(path.join(tmpdir(), "mv-benchmark-"))

  async function render(resolution) {
    // Time the whole call: result.elapsedSeconds stops before Chromium, the page
    // server and temporary music files are cleaned up.
    const started = performance.now()
    const result = await renderVideo({
      markdown,
      markdownBaseDir: path.dirname(inputPath),
      outputPath: "benchmark.mp4",
      cwd: tempDir,
      resolution,
      overwrite: true,
    })
    const elapsedSeconds = (performance.now() - started) / 1000
    const { size } = await stat(result.outputPath)
    return { ...result, elapsedSeconds, sizeBytes: size }
  }

  try {
    process.stderr.write("Warm-up (480p, not counted)\n")
    await render("480p")

    // Alternate resolutions within each round so heat build-up on fanless
    // machines doesn't fall entirely on whichever resolution runs last.
    const results = new Map(resolutions.map((resolution) => [resolution, []]))
    for (let round = 1; round <= runs; round += 1) {
      for (const resolution of resolutions) {
        const result = await render(resolution)
        results.get(resolution).push(result)
        process.stderr.write(
          `Run ${round}/${runs} ${resolution}: ${result.elapsedSeconds.toFixed(1)}s\n`,
        )
      }
    }

    const summaries = resolutions.map((resolution) =>
      summarize(resolution, results.get(resolution)),
    )
    const machine = {
      cpu: cpus()[0]?.model ?? "unknown",
      memoryGb: Math.round(totalmem() / 1024 ** 3),
      os: `${platform()} ${release()}`,
      node: process.version,
    }
    if (values.json) {
      process.stdout.write(`${JSON.stringify({ machine, summaries }, null, 2)}\n`)
      return
    }
    const { totalFrames, videoSeconds } = summaries[0]
    process.stdout.write(
      `${machine.cpu}, ${machine.memoryGb} GB, ${machine.os}, Node ${machine.node}\n` +
        `${path.basename(inputPath)}: ${videoSeconds.toFixed(1)}s, ${totalFrames} frames, ${runs} run(s) each\n\n` +
        `${formatMarkdownTable(summaries)}\n`,
    )
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
}

main().catch((error) => {
  process.stderr.write(`benchmark: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
