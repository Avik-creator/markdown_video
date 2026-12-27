"use client"

import { useEffect, useState } from "react"
import { Button } from "@components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@components/ui/dialog"
import { Trash2 } from "lucide-react"
import {
  deleteSavedProject,
  hasUnsavedChanges,
  openSavedProject,
  refreshAccount,
  saveProject,
  signIn,
  signOut,
  useAccount,
  useOpenProject,
} from "@/lib/use-account"

const BAR_BUTTON =
  "inline-flex h-7 items-center rounded-md border border-border px-2.5 font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground transition-colors duration-200 hover:border-line-strong hover:bg-surface hover:text-foreground disabled:pointer-events-none disabled:opacity-60"

/** My Projects and Save, for the editor's top bar. Hidden where accounts are not set up. */
export function ProjectButtons() {
  const available = useAccount((state) => state.account?.available)
  const saving = useAccount((state) => state.saving)
  const { unchanged } = useOpenProject()
  const [showProjects, setShowProjects] = useState(false)
  if (!available) return null

  return (
    <>
      <button type="button" className={BAR_BUTTON} onClick={() => setShowProjects(true)}>
        My Projects
      </button>
      <button
        type="button"
        className={BAR_BUTTON}
        disabled={saving || unchanged}
        onClick={() => void saveProject()}
        title="Save to My Projects (Ctrl+S)"
      >
        {saving ? "Saving" : unchanged ? "Saved" : "Save"}
      </button>
      <MyProjects open={showProjects} onOpenChange={setShowProjects} />
    </>
  )
}

function MyProjects({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const account = useAccount((state) => state.account)
  const { id: openId, unchanged } = useOpenProject()
  const [confirming, setConfirming] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setConfirming(null)
    void refreshAccount()
  }, [open])

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true)
    await action()
    setBusy(false)
    setConfirming(null)
  }

  const openProject = (id: string) => {
    if (id === openId && unchanged) return onOpenChange(false)
    if (hasUnsavedChanges() && !confirm("Open this project? Changes you have not saved will be lost.")) return
    void run(async () => {
      if (await openSavedProject(id)) onOpenChange(false)
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg border-border bg-panel text-foreground dark:bg-panel">
        <DialogHeader>
          <DialogTitle className="font-serif font-semibold">My Projects</DialogTitle>
          <DialogDescription className="text-muted-foreground">
            {account?.user
              ? "Click a project to open it. Its share link always shows the last saved version."
              : "Sign in to save projects and open them on any computer."}
          </DialogDescription>
        </DialogHeader>

        {!account?.user ? (
          <Button type="button" onClick={() => signIn()} className="w-full">
            Sign in with GitHub
          </Button>
        ) : (
          <div className="min-w-0 space-y-4">
            {account.projects.length === 0 ? (
              <p className="rounded-lg bg-surface p-4 text-sm text-muted-foreground">
                No projects yet. Press Save in the top bar to add the one you are working on.
              </p>
            ) : (
              <ul className="max-h-80 divide-y divide-border overflow-y-auto rounded-lg border border-border">
                {account.projects.map(({ id, title, updatedAt }) => (
                  <li key={id} className="flex items-center gap-1 pr-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => openProject(id)}
                      className="min-w-0 flex-1 px-3 py-2.5 text-left hover:bg-surface focus-visible:bg-surface focus-visible:outline-none"
                    >
                      <span className="block truncate text-sm font-medium">{title}</span>
                      <span className="text-xs text-muted-foreground">
                        {id === openId ? "Open now" : `Saved ${new Date(updatedAt).toLocaleDateString()}`}
                      </span>
                    </button>
                    {confirming === id ? (
                      <>
                        <Button type="button" variant="destructive" size="sm" disabled={busy} onClick={() => void run(() => deleteSavedProject(id))}>
                          Delete
                        </Button>
                        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setConfirming(null)}>
                          Cancel
                        </Button>
                      </>
                    ) : (
                      <Button type="button" variant="ghost" size="sm" disabled={busy} aria-label={`Delete ${title}`} onClick={() => setConfirming(id)}>
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="truncate">
                {confirming ? "Deleting also breaks its links and embeds." : `Signed in as ${account.user.login}`}
              </span>
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void run(signOut)}>
                Sign out
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
