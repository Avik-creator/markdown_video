import { ASPECT_RATIOS, type AspectRatioType } from "@markdown-video/core"

const DEFAULT_ASPECT_RATIO: AspectRatioType = "16:9"

/** The player page for a share link. The aspect ratio is not part of the document. */
export function toEmbedUrl(shareLink: string, aspectRatio: AspectRatioType = DEFAULT_ASPECT_RATIO): string {
  const share = new URL(shareLink)
  const project = share.searchParams.get("project")
  const embed = new URL(project ? `/embed/${encodeURIComponent(project)}` : "/embed", share.origin)
  const md = share.searchParams.get("md")
  if (!project && md) embed.searchParams.set("md", md)
  if (aspectRatio !== DEFAULT_ASPECT_RATIO) embed.searchParams.set("ratio", aspectRatio)
  return embed.toString()
}

export function parseEmbedAspectRatio(value: string | undefined): AspectRatioType {
  return ASPECT_RATIOS.find((ratio) => ratio === value) ?? DEFAULT_ASPECT_RATIO
}
