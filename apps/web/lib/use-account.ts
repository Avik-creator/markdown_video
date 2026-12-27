"use client"

import { useCallback, useEffect, useState } from "react"
import { z } from "zod"

const accountSchema = z.object({
  available: z.boolean(),
  user: z.object({ login: z.string() }).nullish(),
  projects: z.array(z.object({ id: z.string(), title: z.string(), createdAt: z.string() })).default([]),
  limit: z.number().default(0),
})

export type Account = z.infer<typeof accountSchema>

async function errorMessage(response: Response, fallback: string) {
  const parsed = z.object({ error: z.string() }).safeParse(await response.json().catch(() => null))
  return parsed.success ? parsed.data.error : fallback
}

/** The signed-in account, or null while unknown. Kept current only while `active`. */
export function useAccount(active: boolean) {
  const [account, setAccount] = useState<Account | null>(null)

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/account")
      if (response.ok) setAccount(accountSchema.parse(await response.json()))
    } catch {
      // Accounts are an extra; sharing works without them.
    }
  }, [])

  useEffect(() => {
    if (!active) return
    void refresh()
    // Signing in happens in another tab.
    window.addEventListener("focus", refresh)
    return () => window.removeEventListener("focus", refresh)
  }, [active, refresh])

  /** Keep a script in the account. Returns its project ID. */
  const keep = async (markdown: string) => {
    const response = await fetch("/api/account/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markdown }),
    })
    if (!response.ok) throw new Error(await errorMessage(response, "The project could not be kept."))
    const { projectId } = z.object({ projectId: z.string() }).parse(await response.json())
    await refresh()
    return projectId
  }

  const remove = async (id: string) => {
    const response = await fetch(`/api/account/projects/${encodeURIComponent(id)}`, { method: "DELETE" })
    // Already gone, for example deleted in another tab.
    if (!response.ok && response.status !== 404) {
      throw new Error(await errorMessage(response, "The project could not be deleted."))
    }
    await refresh()
  }

  const signOut = async () => {
    const response = await fetch("/api/auth/sign-out", { method: "POST" })
    if (!response.ok) throw new Error("Could not sign out.")
    await refresh()
  }

  return { account, keep, remove, signOut }
}
