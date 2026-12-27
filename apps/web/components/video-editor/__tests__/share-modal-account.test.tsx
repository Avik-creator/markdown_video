// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ShareModal } from "../share-modal"
import { useVideoStore } from "@/lib/use-video-store"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
let account: Record<string, unknown>
const requests: string[] = []

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
const button = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("button, a")].find(
    (element) => (element.getAttribute("aria-label") ?? element.textContent)?.trim() === name
  )
async function click(name: string) {
  const element = button(name)
  if (!element) throw new Error(`No button "${name}" in: ${document.body.textContent}`)
  await act(async () => {
    // Radix tabs react to mousedown.
    element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    element.click()
  })
  await settle()
}
const link = () => document.querySelector<HTMLInputElement>("#project-share-link")!.value

async function open() {
  await act(async () => root.render(<ShareModal open onOpenChange={() => undefined} />))
  await settle()
}

beforeEach(() => {
  requests.length = 0
  useVideoStore.setState({ markdown: "!scene\n!text\nHello" })
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    requests.push(`${init?.method ?? "GET"} ${url}`)
    if (url === "/api/account/projects") return Response.json({ projectId: "abcdefghijk" })
    if (init?.method === "DELETE") account = { ...account, projects: [] }
    if (url === "/api/auth/sign-out") account = { available: true, user: null }
    return Response.json(account)
  })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const signedIn = {
  available: true,
  user: { login: "octocat" },
  limit: 50,
  projects: [{ id: "kept1234567", title: "Launch", createdAt: "2026-12-27T00:00:00.000Z" }],
}

describe("ShareModal accounts", () => {
  it("shows nothing about accounts when they are not set up", async () => {
    account = { available: false }
    await open()
    expect(button("Your Projects")).toBeUndefined()
    expect(button("Keep in your account")).toBeUndefined()
    expect(link()).toContain("/editor?md=")
  })

  it("offers sign-in in a new tab, and notices it on return", async () => {
    account = { available: true, user: null }
    await open()
    await click("Your Projects")
    expect(button("Sign in with GitHub")).toMatchObject({ target: "_blank", pathname: "/api/auth/github" })

    account = signedIn
    await act(async () => void window.dispatchEvent(new Event("focus")))
    await settle()
    expect(document.body.textContent).toContain("octocat · 1 of 50 projects")
  })

  it("keeps a project only when asked, and shares its short link", async () => {
    account = signedIn
    await open()
    expect(requests).toEqual(["GET /api/account"])
    await click("Keep in your account")
    expect(requests).toContain("POST /api/account/projects")
    expect(link()).toMatch(/\/editor\?project=abcdefghijk$/)
    expect(document.body.textContent).toContain("works until you delete the project")
  })

  it("asks before deleting, and signs out", async () => {
    account = signedIn
    await open()
    await click("Your Projects")
    await click("Delete Launch")
    expect(requests.some((request) => request.startsWith("DELETE"))).toBe(false)
    await click("Delete")
    expect(requests).toContain("DELETE /api/account/projects/kept1234567")
    expect(document.body.textContent).toContain("Nothing kept yet")
    await click("Sign out")
    expect(button("Sign in with GitHub")).toBeDefined()
  })
})
