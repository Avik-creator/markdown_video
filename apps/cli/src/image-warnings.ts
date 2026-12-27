export interface ImageLoadFailure {
  /** The image source as rendered into the scene. */
  src: string
  reason: "failed" | "timeout"
  /** Why, when more is known than that loading failed. */
  detail?: string | undefined
}

const MAX_SOURCE_LENGTH = 200

function describeSource(src: string) {
  return src.length <= MAX_SOURCE_LENGTH
    ? src
    : `${src.slice(0, MAX_SOURCE_LENGTH)}…`
}

function describeReason(
  failure: ImageLoadFailure,
  allowRemoteNetwork: boolean,
) {
  if (failure.detail) return ` (${failure.detail})`
  if (failure.reason === "timeout") return " (timed out)"
  if (!allowRemoteNetwork && /^(https?:)?\/\//i.test(failure.src)) {
    return " (blocked by --deny-remote-network)"
  }
  return ""
}

export function imageFailureMessage(failure: ImageLoadFailure) {
  const detail = failure.detail ? ` (${failure.detail})` : ""
  return `Image could not be loaded: ${describeSource(failure.src)}${detail}`
}

/** One stderr line per image that is missing from the rendered frames. */
export function formatImageWarnings(
  failures: ImageLoadFailure[],
  { allowRemoteNetwork }: { allowRemoteNetwork: boolean },
) {
  return failures
    .map(
      (failure) =>
        `Warning: image could not be loaded: ${describeSource(failure.src)}${describeReason(failure, allowRemoteNetwork)}\n`,
    )
    .join("")
}
