"use client"

import { useMemo } from "react"
import { toast } from "sonner"
import { z } from "zod"
import { create } from "zustand"
import { DEFAULT_MARKDOWN, NEW_PROJECT_MARKDOWN } from "@/lib/default-markdown"
import { flushPendingEditorText } from "@/lib/editor/codemirror/store-sync"
import { projectTitle } from "@/lib/project-title"
import { useVideoStore, type OpenProject } from "@/lib/use-video-store"

const accountSchema = z.object({
  available: z.boolean(),
  user: z.object({ login: z.string() }).nullish(),
  projects: z.array(z.object({ id: z.string(), title: z.string(), updatedAt: z.string() })).default([]),
  limit: z.number().default(0),
})

type Account = z.infer<typeof accountSchema>

interface AccountStore {
  account: Account | null
  saving: boolean
}

export const useAccount = create<AccountStore>()((): AccountStore => ({ account: null, saving: false }))

/** Tells scripts apart (cyrb53, 53 bits) without storing the saved one a second time. */
function fingerprint(text: string) {
  let a = 0xdeadbeef
  let b = 0x41c6ce57
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    a = Math.imul(a ^ code, 2654435761)
    b = Math.imul(b ^ code, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return `${text.length}:${4294967296 * (2097151 & b) + (a >>> 0)}`
}

/** The open project's id, if it is one of this account's and not someone else's link. */
function ownProjectId(account: Account | null, open: OpenProject | null) {
  return open && account?.projects.some(({ id }) => id === open.id) ? open.id : null
}

/** The saved project in the editor, and whether it has changes that are not saved. */
export function useOpenProject() {
  const account = useAccount((state) => state.account)
  const open = useVideoStore((state) => state.openProject)
  const markdown = useVideoStore((state) => state.markdown)
  const id = ownProjectId(account, open)
  const saved = open?.saved
  const unchanged = useMemo(() => id !== null && fingerprint(markdown) === saved, [id, markdown, saved])
  return { id, unchanged }
}

/** Show a script that came from a share link, which may be the owner's own project. */
export function openLinkedScript(markdown: string, projectId: string | null) {
  useVideoStore.getState().replaceDocument(markdown, projectId ? { id: projectId, saved: fingerprint(markdown) } : null)
}

const STARTER_SCRIPTS = [DEFAULT_MARKDOWN, NEW_PROJECT_MARKDOWN, ""].map((script) => script.trim())

/** Whether replacing the script would lose work: it is neither saved nor an untouched starter. */
export function hasUnsavedChanges() {
  flushPendingEditorText()
  const { markdown, openProject } = useVideoStore.getState()
  const saved =
    ownProjectId(useAccount.getState().account, openProject) !== null && fingerprint(markdown) === openProject?.saved
  return !saved && !STARTER_SCRIPTS.includes(markdown.trim())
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

/** False when the account could not be read. The editor works without it. */
export async function refreshAccount() {
  try {
    const response = await fetch("/api/account")
    if (!response.ok) return false
    useAccount.setState({ account: accountSchema.parse(await response.json()) })
    return true
  } catch {
    return false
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
  const requestedAt = Number(sessionStorage.getItem(SAVE_AFTER_SIGN_IN))
  const saveRequested = Date.now() - requestedAt < SIGN_IN_MINUTES * 60_000
  if (!(await refreshAccount())) {
    // The request stays, so reloading finishes the save.
    if (saveRequested) toast.error("Your project is not saved yet: your account could not be reached. Reload to try again.")
    return
  }
  sessionStorage.removeItem(SAVE_AFTER_SIGN_IN)
  if (useAccount.getState().account?.user && saveRequested) await saveProject()
}

/** Save the script: over the open project, or as a new one. Signs in first if needed. */
export async function saveProject() {
  const { account, saving } = useAccount.getState()
  if (!account?.available || saving) return
  if (!account.user) return signIn({ thenSave: true })

  flushPendingEditorText()
  const { markdown, openProject, documentRevision } = useVideoStore.getState()
  const send = (method: string, url: string) =>
    request(
      url,
      { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ markdown }) },
      "The project could not be saved."
    )
  useAccount.setState({ saving: true })
  try {
    const id = ownProjectId(account, openProject)
    let result = id ? await send("PUT", `/api/account/projects/${id}`) : null
    // New, or deleted in another tab meanwhile.
    if (!result || result.status === 404) result = await send("POST", "/api/account/projects")
    // The session ran out while the editor was open.
    if (result.status === 401) return signIn({ thenSave: true })
    if (!result.ok) throw new Error(result.error)
    const { projectId } = z.object({ projectId: z.string() }).parse(result.body)
    useAccount.setState(({ account }) => ({
      account: account && {
        ...account,
        projects: [
          { id: projectId, title: projectTitle(markdown), updatedAt: new Date().toISOString() },
          ...account.projects.filter((project) => project.id !== projectId),
        ],
      },
    }))
    // Something else may have been opened while this was being saved.
    if (useVideoStore.getState().documentRevision === documentRevision) {
      useVideoStore.setState({ openProject: { id: projectId, saved: fingerprint(markdown) } })
    }
    toast.success("Saved to My Projects", { id: "project-saved" })
  } catch (error) {
    report(error)
  } finally {
    useAccount.setState({ saving: false })
  }
}

/** Show a saved project in the editor. False when it could not be loaded. */
export async function openSavedProject(id: string) {
  flushPendingEditorText()
  const before = useVideoStore.getState()
  try {
    const result = await request(`/api/projects?id=${encodeURIComponent(id)}`, {}, "The project could not be opened.")
    if (!result.ok) throw new Error(result.error)
    const { markdown } = z.object({ markdown: z.string() }).parse(result.body)
    // Commits pending typing, so undo can bring back what was open before.
    flushPendingEditorText()
    const now = useVideoStore.getState()
    if (now.markdown !== before.markdown || now.documentRevision !== before.documentRevision) {
      throw new Error("The project was not opened, because the script changed meanwhile.")
    }
    now.replaceDocument(markdown, { id, saved: fingerprint(markdown) })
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
