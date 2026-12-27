// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ProjectButtons } from "../my-projects"
import { ShareModal } from "../share-modal"
import { NEW_PROJECT_MARKDOWN } from "@/lib/default-markdown"
import { hasUnsavedChanges, openLinkedScript, openSavedProject, saveProject, startAccount, useAccount } from "@/lib/use-account"
import { useVideoStore } from "@/lib/use-video-store"

const script = (text: string) => `!scene\n!text\n${text}`
let server: { signedIn: boolean; projects: Map<string, string> }
let requests: string[]
let offline: boolean
const assign = vi.fn()

beforeEach(() => {
  server = { signedIn: true, projects: new Map() }
  requests = []
  offline = false
  sessionStorage.clear()
  useAccount.setState({ account: null, saving: false })
  useVideoStore.setState({ markdown: script("Mine"), persistenceFailed: false, openProject: null, documentStart: 0, history: { past: [], future: [] } })
  const testLocation = { href: "http://localhost/editor", origin: "http://localhost", search: "", assign }
  vi.stubGlobal("location", testLocation)
  vi.stubGlobal("confirm", vi.fn(() => true))
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET"
    if (url !== "/api/account") requests.push(`${method} ${url}`)
    const id = url.split("/").pop()!
    if (url === "/api/account") {
      if (offline) return Response.json({ error: "Unavailable" }, { status: 503 })
      return Response.json(
        server.signedIn
          ? {
              available: true,
              user: { login: "octocat" },
              limit: 50,
              projects: [...server.projects].map(([id, text]) => ({ id, title: text.split("\n")[2], updatedAt: "2026-12-27T00:00:00Z" })),
            }
          : { available: true, user: null }
      )
    }
    if (url.startsWith("/api/projects?id=")) return Response.json({ markdown: server.projects.get(url.split("=")[1]!) })
    if (!server.signedIn) return Response.json({ error: "Sign in first" }, { status: 401 })
    if (method === "DELETE") return Response.json({ deleted: server.projects.delete(id) })
    const { markdown } = JSON.parse(init.body as string) as { markdown: string }
    if (method === "PUT" && !server.projects.has(id)) return Response.json({ error: "Project not found" }, { status: 404 })
    const projectId = method === "PUT" ? id : `project-${server.projects.size + 1}`
    server.projects.set(projectId, markdown)
    return Response.json({ projectId })
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  assign.mockReset()
})

async function start() {
  render(<ProjectButtons />)
  await act(startAccount)
}
const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole("button", { name })))
const edit = (text: string) => act(async () => useVideoStore.getState().setMarkdown(script(text)))

describe("saving", () => {
  it("saves once as new, then over the same project", async () => {
    await start()
    expect(hasUnsavedChanges()).toBe(true)
    await press("Save")
    expect(hasUnsavedChanges()).toBe(false)
    expect((screen.getByRole("button", { name: "Saved" }) as HTMLButtonElement).disabled).toBe(true)

    await edit("Changed")
    expect(hasUnsavedChanges()).toBe(true)
    await press("Save")
    expect(requests).toEqual(["POST /api/account/projects", "PUT /api/account/projects/project-1"])
    expect([...server.projects.values()]).toEqual([script("Changed")])
  })

  it("signs in first when needed, and finishes the save on return", async () => {
    server.signedIn = false
    await start()
    await press("Save")
    expect(assign).toHaveBeenCalledWith("/api/auth/github")
    expect(requests).toEqual([])

    cleanup()
    server.signedIn = true
    await start()
    expect([...server.projects.values()]).toEqual([script("Mine")])

    // Only once.
    cleanup()
    await start()
    expect(requests).toEqual(["POST /api/account/projects"])
  })

  it("does not leave the page when the browser could not keep the script", async () => {
    server.signedIn = false
    useVideoStore.setState({ persistenceFailed: true })
    await start()
    await press("Save")
    expect(assign).not.toHaveBeenCalled()
  })

  it("saves as new after the project was deleted elsewhere, or came from someone else's link", async () => {
    await start()
    await press("Save")
    server.projects.clear()
    await edit("Changed")
    await press("Save")
    expect(requests.at(-1)).toBe("POST /api/account/projects")

    act(() => openLinkedScript(script("Theirs"), "someone-elses"))
    await press("Save")
    expect(requests.at(-1)).toBe("POST /api/account/projects")
    expect(requests.join()).not.toContain("someone-elses")
  })
})

describe("never overwrites another project", () => {
  const PUTS = () => requests.filter((line) => line.startsWith("PUT"))
  beforeEach(() => {
    server.projects.set("a", script("A"))
    server.projects.set("b", script("B"))
  })
  const both = () => [server.projects.get("a"), server.projects.get("b")]

  it("when a save finishes after another project was opened", async () => {
    await start()
    await act(() => openSavedProject("a"))
    await edit("A2")
    await act(async () => {
      const saving = saveProject()
      useVideoStore.getState().replaceDocument(script("New"))
      await saving
    })
    expect(useVideoStore.getState().openProject).toBeNull()
    await press("Save")
    expect(both()).toEqual([script("A2"), script("B")])
    expect(PUTS()).toEqual(["PUT /api/account/projects/a"])
  })

  it("when undo goes back to the script that was open before", async () => {
    await start()
    await act(() => openSavedProject("a"))
    await act(() => openSavedProject("b"))
    await edit("B2")
    act(() => useVideoStore.getState().undo())
    expect(useVideoStore.getState().openProject?.id).toBe("b")
    act(() => useVideoStore.getState().undo())
    expect(useVideoStore.getState().markdown).toBe(script("A"))
    await press("Save")
    expect(both()).toEqual([script("A"), script("B")])
    expect(PUTS()).toEqual([])
  })

  it("when undo goes past more edits than are remembered", async () => {
    await start()
    await act(() => openSavedProject("a"))
    await act(() => openSavedProject("b"))
    await act(async () => {
      for (let index = 0; index < 50; index += 1) useVideoStore.getState().setMarkdown(script(`B${index}`))
    })
    act(() => {
      while (useVideoStore.getState().markdown !== script("B")) useVideoStore.getState().undo()
    })
    expect(useVideoStore.getState().openProject?.id).toBe("b")
    act(() => useVideoStore.getState().undo())
    expect(useVideoStore.getState().markdown).toBe(script("A"))
    expect(useVideoStore.getState().openProject).toBeNull()
  })

  it("when another tab opened a different project", async () => {
    await start()
    await act(() => openSavedProject("a"))
    const stored = JSON.parse(localStorage.getItem("markdown-video-storage")!)
    localStorage.setItem(
      "markdown-video-storage",
      JSON.stringify({ ...stored, state: { ...stored.state, markdown: script("B"), openProject: { id: "b", saved: "" } } })
    )
    await edit("A2")
    await act(async () => useVideoStore.persist.rehydrate())
    expect(useVideoStore.getState()).toMatchObject({ markdown: script("A2"), openProject: { id: "a" } })
  })

  it("and keeps edits made while a project was loading", async () => {
    await start()
    await act(async () => {
      const opening = openSavedProject("a")
      useVideoStore.getState().setMarkdown(script("Typed meanwhile"))
      expect(await opening).toBe(false)
    })
    expect(useVideoStore.getState().markdown).toBe(script("Typed meanwhile"))
  })
})

describe("when the account cannot be read", () => {
  it("still updates the project it just saved", async () => {
    await start()
    offline = true
    await press("Save")
    await edit("Changed")
    await press("Save")
    expect(requests).toEqual(["POST /api/account/projects", "PUT /api/account/projects/project-1"])
  })

  it("keeps a save that was waiting for sign-in until the next load", async () => {
    sessionStorage.setItem("markdown-video-save-after-sign-in", String(Date.now()))
    offline = true
    await start()
    expect(requests).toEqual([])
    offline = false
    cleanup()
    await start()
    expect(requests).toEqual(["POST /api/account/projects"])
  })
})

it("notices changes that a simple hash misses", async () => {
  await start()
  await edit("Aa")
  await press("Save")
  await edit("BB")
  expect(hasUnsavedChanges()).toBe(true)
})

describe("My Projects", () => {
  it("opens a project in the editor, asking only when changes would be lost", async () => {
    server.projects.set("a", script("First"))
    server.projects.set("b", script("Second"))
    useVideoStore.setState({ markdown: NEW_PROJECT_MARKDOWN })
    await start()
    await press("My Projects")
    await act(async () => void fireEvent.click(screen.getByText("First")))
    await waitFor(() => expect(useVideoStore.getState().markdown).toBe(script("First")))
    expect(confirm).not.toHaveBeenCalled()

    await edit("First, changed")
    vi.mocked(confirm).mockReturnValueOnce(false)
    await press("My Projects")
    await act(async () => void fireEvent.click(screen.getByText("Second")))
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(useVideoStore.getState().markdown).toBe(script("First, changed"))
  })

  it("asks before deleting", async () => {
    server.projects.set("a", script("First"))
    await start()
    await press("My Projects")
    await press("Delete First")
    expect(server.projects.size).toBe(1)
    await press("Delete")
    expect(server.projects.size).toBe(0)
    expect(screen.getByText(/No projects yet/)).toBeTruthy()
  })

  it("offers sign-in when signed out", async () => {
    server.signedIn = false
    await start()
    await press("My Projects")
    await press("Sign in with GitHub")
    expect(assign).toHaveBeenCalledWith("/api/auth/github")
    // Signing in from here saves nothing.
    expect(sessionStorage.length).toBe(0)
  })
})

describe("Share", () => {
  const link = () => (document.querySelector("#project-share-link") as HTMLInputElement).value

  it("uses the project's own link once saved, and the script itself after changes", async () => {
    await start()
    await press("Save")
    render(<ShareModal open onOpenChange={() => undefined} />)
    await waitFor(() => expect(link()).toBe("http://localhost/editor?project=project-1"))
    await edit("Changed")
    await waitFor(() => expect(link()).toContain("/editor?md="))
  })
})
