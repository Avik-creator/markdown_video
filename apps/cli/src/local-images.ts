import { realpath, stat } from "node:fs/promises"
import path from "node:path"

/** Image formats Chromium can draw, with the type each must be served as. */
export const LOCAL_IMAGE_TYPES: Record<string, string> = {
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
}

export const LOCAL_MEDIA_PREFIX = "/__media/"

export interface LocalImages {
  /** Document source to the URL path the render page loads it from. */
  urls: Record<string, string>
  /** URL path to the real file, the only files the page server may read. */
  files: Map<string, string>
  /** Why a local-looking source cannot be used. */
  problems: Map<string, string>
}

/** True for `./shot.png` or `img/shot.png`; false for URLs and `/rooted` paths. */
function isDocumentRelative(src: string) {
  return !/^[a-z][a-z0-9+.-]*:/i.test(src) && !src.startsWith("/") && !src.startsWith("\\")
}

export function isInside(root: string, candidate: string) {
  const relative = path.relative(root, candidate)
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  )
}

async function resolveLocalImage(src: string, baseDir: string, roots: string[]) {
  const withoutQuery = src.replace(/[?#].*$/, "")
  let decoded: string
  try {
    decoded = decodeURIComponent(withoutQuery)
  } catch {
    decoded = withoutQuery
  }

  if (!LOCAL_IMAGE_TYPES[path.extname(decoded).toLowerCase()]) {
    return { problem: "not a supported image type" }
  }
  // Compare real paths, so a symlink cannot lead outside the allowed folders.
  const file = await realpath(path.resolve(baseDir, decoded)).catch(() => null)
  if (!file || !(await stat(file)).isFile()) return { problem: "file not found" }
  if (!roots.some((root) => isInside(root, file))) {
    return { problem: "outside the script's folder and the working directory" }
  }
  if (!LOCAL_IMAGE_TYPES[path.extname(file).toLowerCase()]) {
    return { problem: "not a supported image type" }
  }
  return { file }
}

/**
 * Map the document's relative image sources to files beside it. Files must be
 * inside the script's folder or the working directory.
 */
export async function prepareLocalImages({
  sources,
  baseDir,
  cwd,
}: {
  sources: string[]
  baseDir: string
  cwd: string
}): Promise<LocalImages> {
  const roots = await Promise.all(
    [baseDir, cwd].map((dir) => realpath(dir).catch(() => path.resolve(dir))),
  )
  const images: LocalImages = { urls: {}, files: new Map(), problems: new Map() }

  for (const src of sources.filter(isDocumentRelative)) {
    const result = await resolveLocalImage(src, baseDir, roots)
    if (result.file === undefined) {
      images.problems.set(src, result.problem)
      continue
    }
    const url = `${LOCAL_MEDIA_PREFIX}${images.files.size}${path.extname(result.file).toLowerCase()}`
    images.files.set(url, result.file)
    images.urls[src] = url
  }
  return images
}
