"use client"

import { useState } from "react"
import { Button } from "@components/ui/button"
import { Trash2 } from "lucide-react"
import type { Account } from "@/lib/use-account"

export function SignInLink() {
  return (
    <Button asChild type="button" variant="outline" className="w-full border border-border bg-panel hover:bg-surface dark:bg-surface">
      {/* A new tab, so the script open in the editor is not disturbed. */}
      <a href="/api/auth/github" target="_blank" rel="noopener">
        Sign in with GitHub
      </a>
    </Button>
  )
}

interface AccountProjectsProps {
  account: Account
  onDelete: (id: string) => Promise<void>
  onSignOut: () => Promise<void>
}

export function AccountProjects({ account, onDelete, onSignOut }: AccountProjectsProps) {
  const [confirming, setConfirming] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await action()
      setConfirming(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Something went wrong.")
    } finally {
      setBusy(false)
    }
  }

  if (!account.user) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Sign in to keep projects in your account. Their links do not expire, and you can delete them at any time.
          Only your public GitHub profile is read.
        </p>
        <SignInLink />
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
        <span className="truncate">
          {account.user.login} · {account.projects.length} of {account.limit} projects
        </span>
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => run(onSignOut)}>
          Sign out
        </Button>
      </div>

      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

      {account.projects.length === 0 ? (
        <p className="rounded-lg bg-surface p-4 text-sm text-muted-foreground">
          Nothing kept yet. Use “Keep in your account” under Share Link.
        </p>
      ) : (
        <ul className="max-h-72 divide-y divide-border overflow-y-auto rounded-lg border border-border">
          {account.projects.map(({ id, title, createdAt }) => (
            <li key={id} className="flex items-center gap-2 px-3 py-2">
              <div className="min-w-0 flex-1">
                <a
                  href={`/editor?project=${encodeURIComponent(id)}`}
                  target="_blank"
                  rel="noopener"
                  className="block truncate text-sm font-medium hover:underline"
                >
                  {title}
                </a>
                <time dateTime={createdAt} className="text-xs text-muted-foreground">
                  {new Date(createdAt).toLocaleDateString()}
                </time>
              </div>
              {confirming === id ? (
                <>
                  <Button type="button" variant="destructive" size="sm" disabled={busy} onClick={() => run(() => onDelete(id))}>
                    Delete
                  </Button>
                  <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setConfirming(null)}>
                    Cancel
                  </Button>
                </>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  aria-label={`Delete ${title}`}
                  onClick={() => setConfirming(id)}
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">Deleting a project breaks its links and embeds.</p>
    </div>
  )
}
