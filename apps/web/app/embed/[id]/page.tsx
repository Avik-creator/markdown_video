import type { Metadata } from "next"
import { EmbedPage } from "@components/embed-player/embed-page"
import { firstSearchParam } from "@/lib/share-resolution"

export const metadata: Metadata = { title: "Player", robots: { index: false, follow: false } }

/** Player for stored projects. */
export default async function ProjectEmbedPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const [{ id }, { ratio }] = await Promise.all([params, searchParams])
  return <EmbedPage project={id} ratio={firstSearchParam(ratio)} />
}
