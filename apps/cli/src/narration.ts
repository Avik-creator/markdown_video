import { spawn } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { link, mkdir, rename, rm, stat, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"

import type { Scene } from "@markdown-video/core"

import { RenderCancelledError, RenderError, throwIfAborted, UsageError } from "./errors.js"
import { NARRATION_SAMPLE_RATE } from "./ffmpeg.js"

export const VOICE_PROVIDERS = ["openai"] as const
export type VoiceProvider = (typeof VOICE_PROVIDERS)[number]

/**
 * How to speak `!voice` text. Off unless the caller chooses one, so a script
 * alone can neither spend money nor run a program.
 */
export type NarrationOptions =
  | { provider: VoiceProvider }
  /**
   * A shell command that reads the text from stdin and writes an audio file to
   * $MV_VOICE_OUTPUT. $MV_VOICE_NAME is the script's `voice:`, or empty.
   */
  | { command: string }

export interface PreparedNarration {
  sceneIndex: number
  pcmPath: string
  duration: number
}

const SPEECH_TIMEOUT_MS = 60_000
const MAX_SPEECH_BYTES = 64 * 1024 * 1024
const MAX_ERROR_CHARS = 500
/** Requests in flight. Providers limit parallel requests per account. */
const PARALLEL_CLIPS = 3

type Speak = (text: string, voice: string | undefined, outputPath: string, signal?: AbortSignal) => Promise<void>

interface Speaker {
  /** Everything besides text and voice that changes how the result sounds. */
  cacheIdentity: string
  speak: Speak
}

function openAiSpeaker(env: NodeJS.ProcessEnv): Speaker {
  const apiKey = env.OPENAI_API_KEY
  if (!apiKey) throw new UsageError("The openai voice provider needs OPENAI_API_KEY.")
  const baseUrl = (env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, "")
  const model = env.OPENAI_TTS_MODEL || "gpt-4o-mini-tts"
  return {
    cacheIdentity: `openai\n${baseUrl}\n${model}`,
    async speak(text, voice, outputPath, signal) {
      const timeout = AbortSignal.timeout(SPEECH_TIMEOUT_MS)
      const response = await fetch(`${baseUrl}/audio/speech`, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ model, voice: voice ?? "alloy", input: text, response_format: "wav" }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
      if (!response.ok) {
        const detail = (await response.text()).slice(0, MAX_ERROR_CHARS)
        throw new Error(`OpenAI answered HTTP ${response.status}: ${detail}`)
      }
      const audio = Buffer.from(await response.arrayBuffer())
      if (audio.length > MAX_SPEECH_BYTES) throw new Error("the audio is too large")
      await writeFile(outputPath, audio)
    },
  }
}

function commandSpeaker(command: string, timeoutMs?: number): Speaker {
  return {
    cacheIdentity: `command\n${command}`,
    speak: (text, voice, outputPath, signal) =>
      run(command, [], {
        shell: true,
        input: text,
        env: { ...process.env, MV_VOICE_OUTPUT: outputPath, MV_VOICE_NAME: voice ?? "" },
        signal,
        timeoutMs,
      }),
  }
}

function run(
  command: string,
  args: string[],
  options: {
    shell?: boolean
    input?: string
    env?: NodeJS.ProcessEnv
    signal?: AbortSignal | undefined
    timeoutMs?: number | undefined
  } = {},
) {
  return new Promise<void>((resolve, reject) => {
    throwIfAborted(options.signal)
    // Its own process group, so programs started by a shell command stop too.
    const ownGroup = process.platform !== "win32"
    const child = spawn(command, args, {
      shell: options.shell ?? false,
      stdio: ["pipe", "ignore", "pipe"],
      detached: ownGroup,
      ...(options.env ? { env: options.env } : {}),
    })
    let timedOut = false
    const stop = () => {
      if (child.pid === undefined) return
      try {
        if (ownGroup) process.kill(-child.pid, "SIGKILL")
        else child.kill("SIGKILL")
      } catch {
        // Already gone.
      }
    }
    const timer = setTimeout(() => {
      timedOut = true
      stop()
    }, options.timeoutMs ?? SPEECH_TIMEOUT_MS)
    options.signal?.addEventListener("abort", stop, { once: true })
    const settled = () => {
      clearTimeout(timer)
      options.signal?.removeEventListener("abort", stop)
    }
    let stderr = ""
    child.stderr!.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-MAX_ERROR_CHARS)
    })
    child.once("error", (error) => {
      settled()
      reject(error)
    })
    child.once("close", (code, signal) => {
      settled()
      if (timedOut) reject(new Error("the command took too long"))
      else if (code === 0) resolve()
      else reject(new Error(`the command ${signal ? `was stopped by ${signal}` : `exited with code ${code}`}. ${stderr.trim()}`.trim()))
    })
    // A command that ignores its input may close it early.
    child.stdin!.on("error", () => undefined)
    child.stdin!.end(options.input ?? "")
  })
}

export function defaultVoiceCacheDir(env: NodeJS.ProcessEnv = process.env) {
  return (
    env.MARKDOWN_VIDEO_VOICE_CACHE ||
    path.join(env.XDG_CACHE_HOME || path.join(homedir(), ".cache"), "markdown-video", "voice")
  )
}

async function fileSize(file: string) {
  return (await stat(file).catch(() => null))?.size ?? 0
}

/**
 * Speak every `!voice` text. Clips are kept by text, voice and provider, so
 * rendering a script again uses the same audio and costs nothing.
 */
export async function prepareNarration({
  scenes,
  options,
  ffmpegPath,
  cacheDir: requestedCacheDir = defaultVoiceCacheDir(),
  env = process.env,
  signal,
  commandTimeoutMs,
}: {
  scenes: readonly Scene[]
  options: NarrationOptions
  ffmpegPath: string
  cacheDir?: string | undefined
  env?: NodeJS.ProcessEnv | undefined
  signal?: AbortSignal | undefined
  commandTimeoutMs?: number | undefined
}): Promise<PreparedNarration[]> {
  const spoken = scenes.flatMap(({ voice }, sceneIndex) => (voice ? [{ voice, sceneIndex }] : []))
  if (spoken.length === 0) return []
  const speaker = "command" in options ? commandSpeaker(options.command, commandTimeoutMs) : openAiSpeaker(env)
  // ffmpeg may run in another directory.
  const cacheDir = path.resolve(requestedCacheDir)
  await mkdir(cacheDir, { recursive: true })

  // Scenes that say the same thing share one clip.
  const clips = new Map<string, Promise<string>>()
  const queue = createQueue(PARALLEL_CLIPS)
  const clipFor = (text: string, voice: string | undefined, sceneIndex: number) => {
    const key = createHash("sha256")
      .update(JSON.stringify([speaker.cacheIdentity, NARRATION_SAMPLE_RATE, voice ?? null, text]))
      .digest("hex")
    let clip = clips.get(key)
    if (!clip) {
      clip = queue(() => makeClip(path.join(cacheDir, `${key}.pcm`), text, voice, sceneIndex))
      clips.set(key, clip)
    }
    return clip
  }

  const makeClip = async (pcmPath: string, text: string, voice: string | undefined, sceneIndex: number) => {
    if ((await fileSize(pcmPath)) > 0) return pcmPath
    throwIfAborted(signal)
    const work = path.join(cacheDir, `${randomUUID()}.tmp`)
    await mkdir(work)
    try {
      const source = path.join(work, "speech.wav")
      const decoded = path.join(work, "speech.pcm")
      await speaker.speak(text, voice, source, signal)
      if ((await fileSize(source)) === 0) throw new Error("no audio was written")
      await run(ffmpegPath, [
        "-v", "error", "-nostdin", "-i", source,
        "-vn", "-ac", "1", "-ar", String(NARRATION_SAMPLE_RATE), "-f", "s16le", decoded,
      ], { signal })
      if ((await fileSize(decoded)) === 0) throw new Error("the audio is empty")
      throwIfAborted(signal)
      await publishClip(decoded, pcmPath)
      return pcmPath
    } catch (error) {
      if (signal?.aborted) throw new RenderCancelledError()
      throw new RenderError(
        `Could not make the narration for scene ${sceneIndex + 1}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  }

  return Promise.all(
    spoken.map(async ({ voice, sceneIndex }) => {
      const pcmPath = await clipFor(voice.text, voice.voice, sceneIndex)
      return {
        sceneIndex,
        pcmPath,
        duration: (await fileSize(pcmPath)) / 2 / NARRATION_SAMPLE_RATE,
      }
    }),
  )
}

/**
 * Make a finished clip appear at once. One that a parallel render published
 * first stays, because that render has already timed its scenes to it.
 */
async function publishClip(decoded: string, pcmPath: string) {
  try {
    await link(decoded, pcmPath)
  } catch {
    // Taken, or a file system without hard links.
    if ((await fileSize(pcmPath)) === 0) await rename(decoded, pcmPath)
  }
}

/** Run at most `limit` tasks at once, and none after one has failed. */
function createQueue(limit: number) {
  const waiting: Array<() => void> = []
  let running = 0
  let failure: { error: unknown } | null = null
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (running >= limit) await new Promise<void>((resolve) => waiting.push(resolve))
    running += 1
    try {
      if (failure) throw failure.error
      return await task()
    } catch (error) {
      failure ??= { error }
      throw error
    } finally {
      running -= 1
      waiting.shift()?.()
    }
  }
}
