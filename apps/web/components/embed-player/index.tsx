"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { Pause, Play, Volume2, VolumeX } from "lucide-react"
import {
  getRenderLayoutDimensions,
  parseMarkdownFull,
  type AspectRatioType,
} from "@markdown-video/core"
import { SceneFrame, getSceneAtTime } from "@markdown-video/scenes"
import { PreviewMusicController } from "@/lib/preview-music"
import {
  calculatePreviewFitTransform,
  previewFitTransformToCss,
} from "@components/video-editor/scene-preview/utils/preview-fit"
import { useMeasuredPreviewSize } from "@components/video-editor/scene-preview/utils/use-measured-preview-size"

/** Hidden tabs stop animation frames; do not jump ahead by the time away. */
const MAX_FRAME_DELTA_SECONDS = 0.25

const buttonClass =
  "flex h-9 w-9 shrink-0 items-center justify-center rounded text-foreground hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"

function formatTime(seconds: number): string {
  const whole = Math.floor(seconds)
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`
}

/**
 * Plays one document. It keeps its own state instead of using the editor store,
 * so an embed neither loads the editor nor touches the visitor's saved project.
 */
export function EmbedPlayer({
  markdown,
  aspectRatio,
}: {
  markdown: string
  aspectRatio: AspectRatioType
}) {
  const { scenes, music, locales, localizationStrings, defaultLocale } = useMemo(
    () => parseMarkdownFull(markdown),
    [markdown]
  )
  const duration = useMemo(
    () => scenes.reduce((total, scene) => total + scene.duration, 0),
    [scenes]
  )
  const localization = useMemo(
    () => ({ strings: localizationStrings, locales, defaultLocale, activeLocale: null }),
    [localizationStrings, locales, defaultLocale]
  )

  const [time, setTime] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [isMuted, setIsMuted] = useState(false)
  const musicRef = useRef<PreviewMusicController | null>(null)

  useEffect(() => {
    if (!isPlaying) return
    let frame = 0
    let last: number | null = null
    const tick = (now: number) => {
      const delta = last === null ? 0 : Math.min(Math.max(0, now - last) / 1000, MAX_FRAME_DELTA_SECONDS)
      last = now
      setTime((current) => Math.min(current + delta, duration))
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [isPlaying, duration])

  const hasEnded = time >= duration
  const isRunning = isPlaying && !hasEnded

  useEffect(() => {
    if (hasEnded) setIsPlaying(false)
  }, [hasEnded])

  useEffect(() => {
    if (!music) return
    const audio = new Audio(music.src)
    const controller = new PreviewMusicController(audio)
    musicRef.current = controller
    const pauseWhenHidden = () => {
      if (document.hidden) controller.pause()
    }
    document.addEventListener("visibilitychange", pauseWhenHidden)
    return () => {
      document.removeEventListener("visibilitychange", pauseWhenHidden)
      controller.dispose()
      musicRef.current = null
    }
  }, [music])

  useEffect(() => {
    if (!music) return
    musicRef.current?.sync(
      { isPlaying: isRunning, currentTime: time, playbackSpeed: 1, totalDuration: duration, music },
      { muted: isMuted }
    )
  }, [music, isRunning, time, duration, isMuted])

  const { currentScene, sceneTime } = useMemo(() => getSceneAtTime(scenes, time), [scenes, time])
  const { sizingElementRef, size } = useMeasuredPreviewSize(currentScene !== null)
  const { width, height } = getRenderLayoutDimensions(aspectRatio)
  const fit =
    size &&
    calculatePreviewFitTransform({
      fittedWidth: size.width,
      fittedHeight: size.height,
      logicalWidth: width,
      logicalHeight: height,
    })

  if (!currentScene) {
    return (
      <main className="flex h-dvh items-center justify-center bg-panel text-sm text-muted-foreground">
        This video has no scenes.
      </main>
    )
  }

  const togglePlayback = () => {
    if (hasEnded) setTime(0)
    setIsPlaying(!isRunning)
  }

  return (
    <main className="flex h-dvh flex-col overflow-hidden bg-panel text-foreground">
      <div
        className="flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-preview-canvas"
        style={{ containerType: "size" }}
        onClick={togglePlayback}
      >
        <div
          ref={sizingElementRef}
          className="relative shrink-0"
          style={{
            width: `min(100cqw, calc(100cqh * ${width} / ${height}))`,
            aspectRatio: `${width} / ${height}`,
          }}
        >
          <SceneFrame
            scene={currentScene}
            sceneTime={sceneTime}
            aspectRatio={aspectRatio}
            localization={localization}
            className="absolute left-0 top-0"
            style={{
              transform: fit ? previewFitTransformToCss(fit) : "none",
              transformOrigin: "0 0",
              visibility: fit ? "visible" : "hidden",
            }}
          />
        </div>
      </div>

      <div className="flex items-center gap-3 border-t border-border px-3 py-1.5">
        <button type="button" className={buttonClass} onClick={togglePlayback} aria-label={isRunning ? "Pause" : "Play"}>
          {isRunning ? <Pause className="h-5 w-5" aria-hidden="true" /> : <Play className="h-5 w-5" aria-hidden="true" />}
        </button>
        <input
          type="range"
          min={0}
          max={duration}
          step="any"
          value={time}
          onChange={(event) => setTime(Number(event.target.value))}
          aria-label="Position"
          aria-valuetext={`${formatTime(time)} of ${formatTime(duration)}`}
          className="min-w-0 flex-1 accent-accent"
        />
        <span className="shrink-0 font-mono text-xs text-muted-foreground">
          {formatTime(time)} / {formatTime(duration)}
        </span>
        {music && (
          <button
            type="button"
            className={buttonClass}
            onClick={() => setIsMuted(!isMuted)}
            aria-label={isMuted ? "Unmute" : "Mute"}
          >
            {isMuted ? <VolumeX className="h-4 w-4" aria-hidden="true" /> : <Volume2 className="h-4 w-4" aria-hidden="true" />}
          </button>
        )}
      </div>
    </main>
  )
}
