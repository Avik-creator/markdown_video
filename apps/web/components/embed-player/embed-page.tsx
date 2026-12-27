import { ShareLinkError } from "@components/video-editor/share-link-error"
import { parseEmbedAspectRatio } from "@/lib/embed-url"
import { resolveSharedMarkdown } from "@/lib/share-resolution"
import { EmbedPlayer } from "."

export async function EmbedPage({
  md,
  project,
  ratio,
}: {
  md?: string
  project?: string
  ratio?: string
}) {
  const share = await resolveSharedMarkdown(md, project)
  if (share.status === "ready") {
    return <EmbedPlayer markdown={share.markdown} aspectRatio={parseEmbedAspectRatio(ratio)} />
  }
  return <ShareLinkError kind={share.status === "error" ? share.kind : "project-not-found"} isEmbed />
}
