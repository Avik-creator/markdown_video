import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"

import { parseMarkdown } from "@markdown-video/core"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { parseCliArgs } from "./args.js"
import { prepareNarration } from "./narration.js"

// Stands in for ffmpeg: copies the input file to the output file.
const FAKE_FFMPEG = path.join(import.meta.dirname, "../fixtures/copy-input.mjs")

let cacheDir: string
let server: Server | undefined

beforeEach(async () => {
  cacheDir = await mkdtemp(path.join(tmpdir(), "mv-voice-test-"))
})

afterEach(async () => {
  await rm(cacheDir, { recursive: true, force: true })
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
  server = undefined
})

function script(...voices: string[]) {
  return parseMarkdown(voices.map((voice) => `!scene\n!voice ${voice}\n!text\nHi\n`).join("\n---\n\n"))
}

async function startSpeechApi(respond: (body: Record<string, string>) => { status: number; body: Buffer | string }) {
  const requests: Array<{ url: string; authorization: string; body: Record<string, string> }> = []
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, string>
    requests.push({ url: request.url!, authorization: request.headers.authorization!, body })
    const answer = respond(body)
    response.writeHead(answer.status).end(answer.body)
  })
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve))
  const port = (server.address() as AddressInfo).port
  return { requests, env: { OPENAI_API_KEY: "test-key", OPENAI_BASE_URL: `http://127.0.0.1:${port}/v1` } }
}

describe("prepareNarration", () => {
  it("speaks through OpenAI once per distinct text, then from the cache", async () => {
    // One second of 48 kHz mono 16-bit samples.
    const { requests, env } = await startSpeechApi(() => ({ status: 200, body: Buffer.alloc(96_000) }))
    const scenes = script('"Hello"', '"Bye" voice:nova', '"Hello"')
    const options = { scenes, options: { provider: "openai" as const }, ffmpegPath: FAKE_FFMPEG, cacheDir, env }

    const first = await prepareNarration(options)
    expect(first.map(({ sceneIndex, duration }) => [sceneIndex, duration])).toEqual([[0, 1], [1, 1], [2, 1]])
    expect(requests).toHaveLength(2)
    expect(requests.find((request) => request.body.input === "Bye")).toMatchObject({
      url: "/v1/audio/speech",
      authorization: "Bearer test-key",
      body: { voice: "nova", response_format: "wav" },
    })

    expect(await prepareNarration(options)).toEqual(first)
    expect(requests).toHaveLength(2)
  })

  it("names the scene when a provider fails, and caches nothing", async () => {
    const { env } = await startSpeechApi(() => ({ status: 401, body: "bad key" }))
    await expect(
      prepareNarration({ scenes: script('"Hello"'), options: { provider: "openai" }, ffmpegPath: FAKE_FFMPEG, cacheDir, env }),
    ).rejects.toThrow(/scene 1: OpenAI answered HTTP 401: bad key/)
    expect(await readdir(cacheDir)).toEqual([])
  })

  it("requires an API key only when something is to be spoken", async () => {
    const base = { options: { provider: "openai" as const }, ffmpegPath: FAKE_FFMPEG, cacheDir, env: {} }
    await expect(prepareNarration({ ...base, scenes: script('"Hello"') })).rejects.toThrow(/OPENAI_API_KEY/)
    expect(await prepareNarration({ ...base, scenes: parseMarkdown("!scene\n!text\nHi") })).toEqual([])
  })

  it("passes script text to a command as input, never as shell code", async () => {
    const [clip] = await prepareNarration({
      scenes: script('"$(touch pwned) `id`; hi"'),
      options: { command: 'cat > "$MV_VOICE_OUTPUT"' },
      ffmpegPath: FAKE_FFMPEG,
      cacheDir,
    })
    expect(await readFile(clip!.pcmPath, "utf8")).toBe("$(touch pwned) `id`; hi")
  })

  it("reports a failing or silent command", async () => {
    const base = { scenes: script('"Hello"'), ffmpegPath: FAKE_FFMPEG, cacheDir }
    await expect(prepareNarration({ ...base, options: { command: "echo nope >&2; exit 3" } })).rejects.toThrow(/exited with code 3. nope/)
    await expect(prepareNarration({ ...base, options: { command: "true" } })).rejects.toThrow(/no audio was written/)
  })

  it("stops when the render is cancelled", async () => {
    const abort = new AbortController()
    const pending = prepareNarration({
      scenes: script('"Hello"'),
      options: { command: "exec sleep 30" },
      ffmpegPath: FAKE_FFMPEG,
      cacheDir,
      signal: abort.signal,
    })
    setTimeout(() => abort.abort(), 50)
    await expect(pending).rejects.toThrow(/cancelled/)
  })
})

describe("voice options", () => {
  it("are off by default and checked", () => {
    expect(parseCliArgs(["a.md", "-o", "a.mp4"]).narration).toBeUndefined()
    expect(parseCliArgs(["a.md", "--voice-provider", "openai"]).narration).toEqual({ provider: "openai" })
    expect(parseCliArgs(["a.md", "--voice-command", "say"]).narration).toEqual({ command: "say" })
    expect(() => parseCliArgs(["a.md", "--voice-provider", "nope"])).toThrow(/Unknown --voice-provider/)
    expect(() => parseCliArgs(["a.md", "--voice-provider", "openai", "--deny-remote-network"])).toThrow(/needs the network/)
  })
})
