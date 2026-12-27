"use client"

import { useMemo } from "react"
import { toast } from "sonner"
import { z } from "zod"
import { create } from "zustand"
import { persist } from "zustand/middleware"
import { DEFAULT_MARKDOWN, NEW_PROJECT_MARKDOWN } from "@/lib/default-markdown"
import { flushPendingEditorText } from "@/lib/editor/codemirror/store-sync"
import { useVideoStore } from "@/lib/use-video-store"

const accountSchema = z.object({
  available: z.boolean(),
  user: z.object({ login: z.string() }).nullish(),
  projects: z.array(z.object({ id: z.string(), title: z.string(), updatedAt: z.string() })).default([]),
  limit: z.number().default(0),
})

type Account = z.infer<typeof accountSchema>

interface OpenProject {
  id: string
  /** Fingerprint of the script as last saved or opened. */
  saved: string
}

interface AccountStore {
  account: Account | null
  /** The saved project the editor shows. Only counts while it is in the account's list. */
  open: OpenProject | null
  saving: boolean
}

/** Tells scripts apart cheaply; it does not protect anything. */
function fingerprint(text: string) {
  let hash = 0
  for (let index = 0; index < text.length; index += 1) hash = (Math.imul(hash, 31) + text.charCodeAt(index)) | 0
  return `${text.length}:${hash}`
}

export const useAccount = create<AccountStore>()(
  persist((): AccountStore => ({ account: null, open: null, saving: false }), {
    name: "markdown-video-open-project",
    partialize: ({ open }) => ({ open }),
  })
)

function openProjectId({ account, open }: AccountStore) {
  return open && account?.projects.some(({ id }) => id === open.id) ? open.id : null
}

/** The saved project in the editor, and whether it has changes that are not saved. */
export function useOpenProject() {
  const id = useAccount(openProjectId)
  const saved = useAccount((state) => state.open?.saved)
  const markdown = useVideoStore((state) => state.markdown)
  const unchanged = useMemo(() => id !== null && fingerprint(markdown) === saved, [id, markdown, saved])
  return { id, unchanged }
}

const STARTER_SCRIPTS = [DEFAULT_MARKDOWN, NEW_PROJECT_MARKDOWN, ""].map((script) => script.trim())

/** Whether replacing the script would lose work: it is neither saved nor an untouched starter. */
export function hasUnsavedChanges() {
  flushPendingEditorText()
  const { markdown } = useVideoStore.getState()
  const state = useAccount.getState()
  const saved = openProjectId(state) !== null && fingerprint(markdown) === state.open?.saved
  return !saved && !STARTER_SCRIPTS.includes(markdown.trim())
}

/** Remember which project a script came from; null for a new or unsaved one. */
export function setOpenProject(id: string | null, markdown = "") {
  useAccount.setState({ open: id ? { id, saved: fingerprint(markdown) } : null })
}

async function request(url: string, init: RequestInit, failure: string) {
  const response = await fetch(url, init).catch(() => null)
  if (!response) throw new Error(`${failure} Check your connection.`)
  const body: unknown = await response.json().catch(() => null)
  const error = z.object({ error: z.string() }).safeParse(body)
  return { status: response.status, ok: response.ok, body, error: error.success ? error.data.error : failure }
}

function report(error: unknown) {
  toast.error(error instanceof Error ? error.message : "Something went wrong.")
}

export async function refreshAccount() {
  try {
    const response = await fetch("/api/account")
    if (response.ok) useAccount.setState({ account: accountSchema.parse(await response.json()) })
  } catch {
    // Accounts are an extra; the editor works without them.
  }
}

const SAVE_AFTER_SIGN_IN = "markdown-video-save-after-sign-in"
const SIGN_IN_MINUTES = 10

/** Go to GitHub and come back to the editor, which still has the script. */
export function signIn({ thenSave = false } = {}) {
  flushPendingEditorText()
  if (useVideoStore.getState().persistenceFailed) {
    toast.error("This browser cannot keep your script while you sign in. Download it first from the File menu.")
    return
  }
  if (thenSave) sessionStorage.setItem(SAVE_AFTER_SIGN_IN, String(Date.now()))
  else sessionStorage.removeItem(SAVE_AFTER_SIGN_IN)
  window.location.assign("/api/auth/github")
}

/** Load the account when the editor starts, and finish a save that needed sign-in. */
export async function startAccount() {
  const url = new URL(window.location.href)
  if (url.searchParams.get("signin") === "failed") {
    sessionStorage.removeItem(SAVE_AFTER_SIGN_IN)
    window.history.replaceState(null, "", "/editor")
    toast.error("GitHub sign-in did not work. Your script is still here; please try again.")
  }
  await refreshAccount()
  const requestedAt = Number(sessionStorage.getItem(SAVE_AFTER_SIGN_IN))
  sessionStorage.removeItem(SAVE_AFTER_SIGN_IN)
  if (useAccount.getState().account?.user && Date.now() - requestedAt < SIGN_IN_MINUTES * 60_000) {
    await saveProject()
  }
}

/** Save the script: over the open project, or as a new one. Signs in first if needed. */
export async function saveProject() {
  const { account, saving } = useAccount.getState()
  if (!account?.available || saving) return
  if (!account.user) return signIn({ thenSave: true })

  flushPendingEditorText()
  const { markdown } = useVideoStore.getState()
  const send = (method: string, url: string) =>
    request(
      url,
      { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ markdown }) },
      "The project could not be saved."
    )
  useAccount.setState({ saving: true })
  try {
    const id = openProjectId(useAccount.getState())
    let result = id ? await send("PUT", `/api/account/projects/${id}`) : null
    // New, or deleted in another tab meanwhile.
    if (!result || result.status === 404) result = await send("POST", "/api/account/projects")
    // The session ran out while the editor was open.
    if (result.status === 401) return signIn({ thenSave: true })
    if (!result.ok) throw new Error(result.error)
    setOpenProject(z.object({ projectId: z.string() }).parse(result.body).projectId, markdown)
    await refreshAccount()
    toast.success("Saved to My Projects", { id: "project-saved" })
  } catch (error) {
    report(error)
  } finally {
    useAccount.setState({ saving: false })
  }
}

/** Show a saved project in the editor. False when it could not be loaded. */
export async function openSavedProject(id: string) {
  try {
    const result = await request(`/api/projects?id=${encodeURIComponent(id)}`, {}, "The project could not be opened.")
    if (!result.ok) throw new Error(result.error)
    const { markdown } = z.object({ markdown: z.string() }).parse(result.body)
    // Commits pending typing, so undo can bring back what was open before.
    flushPendingEditorText()
    useVideoStore.getState().setMarkdown(markdown)
    setOpenProject(id, markdown)
    // A reload must not bring back a link's project instead.
    window.history.replaceState(null, "", "/editor")
    return true
  } catch (error) {
    report(error)
    return false
  }
}

export async function deleteSavedProject(id: string) {
  try {
    const result = await request(`/api/account/projects/${encodeURIComponent(id)}`, { method: "DELETE" }, "The project could not be deleted.")
    if (!result.ok && result.status !== 404) throw new Error(result.error)
    await refreshAccount()
  } catch (error) {
    report(error)
  }
}

export async function signOut() {
  try {
    const result = await request("/api/auth/sign-out", { method: "POST" }, "Could not sign out.")
    if (!result.ok) throw new Error(result.error)
    await refreshAccount()
  } catch (error) {
    report(error)
  }
}
