import { once } from "node:events"
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"

import {
  buildMusicAudioFilter,
  buildMusicInputArgs,
  buildMusicOutputArgs,
  getVideoEncodingSettings,
  type MusicTrack,
  type RenderPlan,
} from "@markdown-video/core"

import { RenderError } from "./errors.js"
import { ffmpegInstallInstructions } from "./ffmpeg-check.js"

const MAX_FFMPEG_STDERR_CHARS = 64 * 1024

export interface FFmpegCommandInput {
  plan: RenderPlan
  format: string
  quality: string
  speed: string
  fps: number
  totalDuration: number
  outputPath: string
  overwrite: boolean
  /** Prepared local/temporary input file for document music. Ignored for GIF. */
  music?: (Pick<MusicTrack, "volume" | "fade" | "loop"> & { inputPath: string }) | undefined
  /** Spoken clips and when they start. Ignored for GIF. */
  narration?: NarrationClip[] | undefined
}

/** Narration is decoded once, to measure it, and mixed from the raw samples. */
export const NARRATION_SAMPLE_RATE = 48_000

export interface NarrationClip {
  /** Mono 16-bit little-endian PCM at NARRATION_SAMPLE_RATE. */
  pcmPath: string
  startTime: number
}

function buildNarrationInputArgs(narration: NarrationClip[]) {
  return narration.flatMap(({ pcmPath }) => [
    "-f", "s16le", "-ar", String(NARRATION_SAMPLE_RATE), "-ac", "1", "-i", pcmPath,
  ])
}

/**
 * Place every clip at its scene, and lower the music while someone speaks.
 * Clips never overlap, because a scene lasts at least as long as its clip.
 */
function buildNarrationOutputArgs(
  narration: NarrationClip[],
  musicFilter: string | null,
  totalDuration: number,
) {
  const firstClip = musicFilter ? 2 : 1
  const clips = narration.map(({ startTime }, index) => {
    const samples = Math.round(startTime * NARRATION_SAMPLE_RATE)
    return `[${firstClip + index}:a]adelay=${samples}S:all=1[clip${index}]`
  })
  const labels = narration.map((_, index) => `[clip${index}]`).join("")
  const speech =
    `${labels}amix=inputs=${narration.length}:normalize=0:duration=longest,` +
    `apad=whole_dur=${totalDuration.toFixed(3)},aformat=channel_layouts=stereo`
  const mix = musicFilter
    ? [
        `${speech},asplit=2[speech][key]`,
        `[1:a]${musicFilter},aresample=${NARRATION_SAMPLE_RATE},aformat=channel_layouts=stereo[music]`,
        "[music][key]sidechaincompress=threshold=0.02:ratio=8:attack=50:release=500[ducked]",
        "[ducked][speech]amix=inputs=2:normalize=0:duration=longest,alimiter=limit=0.95:level=0[audio]",
      ]
    : [`${speech}[audio]`]
  return [
    "-filter_complex",
    [...clips, ...mix].join(";"),
    "-map", "0:v:0",
    "-map", "[audio]",
    "-c:a", "aac",
    "-b:a", "128k",
  ]
}

/**
 * Build native ffmpeg arguments as an array. No value is ever concatenated
 * into a shell command, so paths and filter expressions cannot be reparsed by
 * a shell. The mp4 branch intentionally matches the browser exporter's codec,
 * preset/CRF, pixel-format, and duration semantics while replacing its MEMFS
 * frame sequence with image2pipe.
 */
export function buildFfmpegArgs(input: FFmpegCommandInput): string[] {
  const { plan, fps, totalDuration, outputPath, overwrite } = input
  const overwriteFlag = overwrite ? "-y" : "-n"
  const base = [
    "-v",
    "error",
    overwriteFlag,
    "-f",
    "image2pipe",
    // Chromium screenshots are always JPEG in the video path. Naming the
    // decoder avoids relying on image2pipe probe behavior, which differs
    // across ffmpeg major versions when concatenated frames are streamed.
    "-c:v",
    "mjpeg",
    "-framerate",
    String(fps),
    "-i",
    "pipe:0",
    ...(input.music && input.format !== "gif" ? buildMusicInputArgs(input.music, input.music.inputPath) : []),
    ...(input.format !== "gif" ? buildNarrationInputArgs(input.narration ?? []) : []),
  ]

  if (input.format === "gif") {
    // Browsers commonly quantize animated GIFs heavily; a 64-color palette keeps
    // output small and closely parallels the browser exporter's quality=10.
    const gifFps = Math.min(fps, 10)
    const explicitFilter =
      `scale=${plan.width}:${plan.height}:flags=lanczos,` +
      `fps=${gifFps},` +
      "split[x][y];[x]palettegen=max_colors=64[p];[y][p]paletteuse=dither=bayer:bayer_scale=2"
    return [
      ...base,
      "-filter_complex",
      explicitFilter,
      "-loop",
      "0",
      "-f",
      "gif",
      outputPath,
    ]
  }

  const encoding = getVideoEncodingSettings(input.quality, input.speed)
  // Chromium JPEG screenshots are full-range. Convert range explicitly rather
  // than merely naming yuv420p: otherwise current native ffmpeg preserves the
  // input's yuvj420p full-range pixel format, which is not the compatibility
  // target promised by the shared web-export arguments.
  const musicFilter = input.music ? buildMusicAudioFilter(input.music, totalDuration) : null
  const audioOutputArgs = input.narration?.length
    ? buildNarrationOutputArgs(input.narration, musicFilter, totalDuration)
    : musicFilter
      ? buildMusicOutputArgs(musicFilter)
      : []
  return [
    ...base,
    ...audioOutputArgs,
    "-vf",
    `scale=${plan.width}:${plan.height}:flags=lanczos:out_range=limited,setsar=1`,
    "-c:v",
    "libx264",
    "-preset",
    encoding.preset,
    "-crf",
    String(encoding.crf),
    "-pix_fmt",
    "yuv420p",
    "-t",
    totalDuration.toFixed(3),
    outputPath,
  ]
}

export interface FFmpegProcess {
  writeFrame(frame: Buffer): Promise<void>
  finish(): Promise<void>
  abort(): void
}

interface FFmpegCompletion {
  code: number | null
  signal: NodeJS.Signals | null
  spawnError: Error | null
}

function appendCapped(current: string, chunk: Buffer) {
  const next = current + chunk.toString("utf8")
  return next.length <= MAX_FFMPEG_STDERR_CHARS
    ? next
    : next.slice(next.length - MAX_FFMPEG_STDERR_CHARS)
}

function ffmpegFailure(prefix: string, stderr: string) {
  const tail = stderr.trim().split("\n").slice(-8).join("\n").trim()
  return new RenderError(tail ? `${prefix}\n${tail}` : prefix)
}

export function startFfmpeg(
  executable: string,
  args: string[],
  options: { cwd?: string | undefined } = {},
): FFmpegProcess {
  const child: ChildProcessWithoutNullStreams = spawn(executable, args, {
    shell: false,
    stdio: ["pipe", "pipe", "pipe"],
    ...(options.cwd ? { cwd: options.cwd } : {}),
  })

  let stderr = ""
  let spawnError: Error | null = null
  let writeError: Error | null = null
  let completed = false

  child.stderr.on("data", (chunk: Buffer) => {
    stderr = appendCapped(stderr, chunk)
  })
  child.once("error", (error) => {
    spawnError = error
  })
  child.stdin.once("error", (error) => {
    writeError = error
  })

  const completion = new Promise<FFmpegCompletion>((resolve) => {
    child.once("close", (code, signal) => {
      completed = true
      resolve({ code, signal, spawnError })
    })
  })

  function throwWriteFailure(): never {
    if (writeError) {
      throw ffmpegFailure("Failed to write a frame to ffmpeg.", stderr)
    }
    if (spawnError) {
      throw new RenderError(
        `Failed to start ffmpeg executable "${executable}": ${spawnError.message}\n\n${ffmpegInstallInstructions()}`,
        { cause: spawnError },
      )
    }
    if (completed) {
      throw ffmpegFailure("ffmpeg exited before all frames were written.", stderr)
    }
    throw new RenderError("ffmpeg is not accepting frames.")
  }

  return {
    async writeFrame(frame: Buffer) {
      if (writeError || spawnError || completed) throwWriteFailure()
      if (!child.stdin.writable) throwWriteFailure()
      try {
        if (!child.stdin.write(frame)) {
          await once(child.stdin, "drain")
        }
      } catch {
        throwWriteFailure()
      }
      if (writeError || spawnError || completed) throwWriteFailure()
    },

    async finish() {
      if (!child.stdin.destroyed && child.stdin.writable) {
        child.stdin.end()
      }
      const result = await completion
      if (result.spawnError) {
        throw new RenderError(
          `Failed to start ffmpeg executable "${executable}": ${result.spawnError.message}\n\n${ffmpegInstallInstructions()}`,
          { cause: result.spawnError },
        )
      }
      if (result.code !== 0) {
        const reason =
          result.signal != null
            ? `ffmpeg terminated with signal ${result.signal}.`
            : `ffmpeg exited with code ${String(result.code)}.`
        throw ffmpegFailure(reason, stderr)
      }
    },

    abort() {
      if (!child.killed && !completed) {
        child.kill("SIGKILL")
      }
      if (!child.stdin.destroyed) {
        child.stdin.destroy()
      }
    },
  }
}
