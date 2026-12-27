import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  enforceProjectReadRateLimit,
  getRequestHeaders,
  kvExtend,
  kvGet,
  shareLinkErrorComponent,
  shareProjectGateComponent,
  videoEditorComponent,
} = vi.hoisted(() => ({
  enforceProjectReadRateLimit: vi.fn(),
  getRequestHeaders: vi.fn(),
  kvExtend: vi.fn(),
  kvGet: vi.fn(),
  shareLinkErrorComponent: () => null,
  shareProjectGateComponent: () => null,
  videoEditorComponent: () => null,
}));

vi.mock("next/headers", () => ({
  headers: getRequestHeaders,
}));

vi.mock("@/lib/rate-limit", () => ({
  enforceProjectReadRateLimit,
}));

vi.mock("@/lib/kv", () => ({
  getKvBackend: () => "redis",
  getPostgresExecutor: vi.fn(),
  kvExtend,
  kvGet,
}));

vi.mock("@components/video-editor/video-editor", () => ({
  VideoEditor: videoEditorComponent,
}));

vi.mock("@components/video-editor/share-link-error", () => ({
  ShareLinkError: shareLinkErrorComponent,
}));

vi.mock("@components/video-editor/share-project-gate", () => ({
  ShareProjectGate: shareProjectGateComponent,
}));

import EditorPage from "../page";

type EditorSearchParams = {
  md?: string | string[];
  project?: string | string[];
  embed?: string | string[];
};

function renderEditor(params: EditorSearchParams) {
  return EditorPage({ searchParams: Promise.resolve(params) });
}

describe("editor page share-project resolution", () => {
  beforeEach(() => {
    enforceProjectReadRateLimit.mockReset();
    getRequestHeaders.mockReset();
    kvGet.mockReset();

    getRequestHeaders.mockResolvedValue(
      new Headers({ "x-forwarded-for": "198.51.100.77" })
    );
    enforceProjectReadRateLimit.mockResolvedValue(null);
  });

  it("does not rate-limit or touch project storage for ordinary editor usage", async () => {
    const element = await renderEditor({});

    expect(element.type).toBe(videoEditorComponent);
    expect(element.props).toEqual({});
    expect(getRequestHeaders).not.toHaveBeenCalled();
    expect(enforceProjectReadRateLimit).not.toHaveBeenCalled();
    expect(kvGet).not.toHaveBeenCalled();
  });

  it("applies the project rate limit with request headers before reading a valid project share", async () => {
    kvGet.mockResolvedValue("!scene\n!text\nStored project");

    const element = await renderEditor({ project: "abcDEF123-_" });

    expect(getRequestHeaders).toHaveBeenCalledTimes(1);
    expect(enforceProjectReadRateLimit).toHaveBeenCalledTimes(1);
    const [rateLimitSource] = enforceProjectReadRateLimit.mock.calls[0];
    expect(rateLimitSource.headers.get("x-forwarded-for")).toBe("198.51.100.77");
    expect(kvGet).toHaveBeenCalledWith("project:abcDEF123-_");
    expect(element.type).toBe(shareProjectGateComponent);
    expect(element.props).toEqual({
      initialMarkdown: "!scene\n!text\nStored project",
    });
  });

  it("resolves projects stored in the versioned wrapper shape", async () => {
    kvGet.mockResolvedValue(JSON.stringify({ v: 1, markdown: "42" }));

    const element = await renderEditor({ project: "abcDEF123-_" });

    expect(element.type).toBe(shareProjectGateComponent);
    expect(element.props).toEqual({
      initialMarkdown: "42",
    });
  });

  it("recovers legacy scalar-corrupted projects", async () => {
    // A legacy plain-string write whose entire markdown was `42` reads back
    // through the facade as the canonical JSON scalar text.
    kvGet.mockResolvedValue("42");

    const element = await renderEditor({ project: "abcDEF123-_" });

    expect(element.type).toBe(shareProjectGateComponent);
    expect(element.props).toEqual({
      initialMarkdown: "42",
    });
  });

  it("treats unparseable stored values as project-not-found", async () => {
    kvGet.mockResolvedValue("[1,2,3]");

    const element = await renderEditor({ project: "abcDEF123-_" });

    expect(element.type).toBe(shareLinkErrorComponent);
    expect(element.props).toEqual({ kind: "project-not-found" });
  });

  it("does not spend project-lookup rate limit on malformed project IDs", async () => {
    const element = await renderEditor({ project: "invalid" });

    expect(element.type).toBe(shareLinkErrorComponent);
    expect(element.props).toEqual({ kind: "project-not-found" });
    expect(getRequestHeaders).not.toHaveBeenCalled();
    expect(enforceProjectReadRateLimit).not.toHaveBeenCalled();
    expect(kvGet).not.toHaveBeenCalled();
  });

  it("does not swallow headers/rendering control-flow exceptions", async () => {
    const renderingControlError = new Error("rendering control flow");
    getRequestHeaders.mockRejectedValueOnce(renderingControlError);

    await expect(renderEditor({ project: "abcDEF123-_" })).rejects.toBe(renderingControlError);
    expect(enforceProjectReadRateLimit).not.toHaveBeenCalled();
    expect(kvGet).not.toHaveBeenCalled();
  });

  it("shows the rate-limited error and skips storage when the project lookup hits a 429", async () => {
    enforceProjectReadRateLimit.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Rate limit exceeded" }), {
        status: 429,
        headers: { "content-type": "application/json" },
      })
    );

    const element = await renderEditor({ project: "abcDEF123-_" });

    expect(element.type).toBe(shareLinkErrorComponent);
    expect(element.props).toEqual({ kind: "rate-limited" });
    expect(kvGet).not.toHaveBeenCalled();
  });

  it("shows temporary unavailability when rate limiting itself is unavailable (503)", async () => {
    enforceProjectReadRateLimit.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Rate limiting is unavailable" }), {
        status: 503,
        headers: { "content-type": "application/json" },
      })
    );

    const element = await renderEditor({ project: "abcDEF123-_" });

    expect(element.type).toBe(shareLinkErrorComponent);
    expect(element.props).toEqual({ kind: "project-unavailable" });
    expect(kvGet).not.toHaveBeenCalled();
  });

  it.each([
    [{ project: "abcDEF123-_", embed: "true" }, "/embed/abcDEF123-_"],
    [{ md: "a+b/c=", embed: "true" }, "/embed?md=a%2Bb%2Fc%3D"],
  ])("sends older embeds to the player page", async (params, target) => {
    await expect(renderEditor(params)).rejects.toMatchObject({
      digest: expect.stringContaining(target),
    });
    expect(kvGet).not.toHaveBeenCalled();
  });
});
