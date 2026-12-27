import type { Metadata } from "next"
import { redirect } from "next/navigation"
import { VideoEditor } from "@components/video-editor/video-editor"
import { ShareLinkError } from "@components/video-editor/share-link-error"
import { ShareProjectGate } from "@components/video-editor/share-project-gate"
import { firstSearchParam, resolveSharedMarkdown } from "@/lib/share-resolution"

export const metadata: Metadata = {
  title: "Editor",
  description:
    "Create and edit markdown videos with a powerful visual editor. Add scenes, animations, code blocks, and export to video.",
  openGraph: {
    title: "Markdown Video Editor",
    description: "Create and edit markdown videos with a powerful visual editor.",
  },
  twitter: {
    title: "Markdown Video Editor",
    description: "Create and edit markdown videos with a powerful visual editor.",
  },
}

type EditorSearchParams = {
  md?: string | string[]
  project?: string | string[]
  embed?: string | string[]
}

export default async function EditorPage({
  searchParams,
}: {
  searchParams: Promise<EditorSearchParams>
}) {
  const params = await searchParams
  const md = firstSearchParam(params.md)
  const project = firstSearchParam(params.project)

  // Embeds published before the player had its own page.
  if (firstSearchParam(params.embed) === "true" && (md !== undefined || project !== undefined)) {
    redirect(
      project !== undefined
        ? `/embed/${encodeURIComponent(project)}`
        : `/embed?md=${encodeURIComponent(md ?? "")}`
    )
  }

  const shareResolution = await resolveSharedMarkdown(md, project)

  if (shareResolution.status === "error") {
    return <ShareLinkError kind={shareResolution.kind} />
  }

  if (shareResolution.status === "ready") {
    return <ShareProjectGate initialMarkdown={shareResolution.markdown} />
  }

  return <VideoEditor />
}
