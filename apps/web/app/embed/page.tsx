import type { Metadata } from "next"
import { EmbedPage } from "@components/embed-player/embed-page"
import { firstSearchParam } from "@/lib/share-resolution"

export const metadata: Metadata = { title: "Player", robots: { index: false, follow: false } }

/** Player for share links that carry the whole document in the URL. */
export default async function InlineEmbedPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { md, ratio } = await searchParams
  return <EmbedPage md={firstSearchParam(md)} ratio={firstSearchParam(ratio)} />
}
