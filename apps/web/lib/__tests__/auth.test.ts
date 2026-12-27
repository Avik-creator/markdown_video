import { createHash } from "crypto";
import { NextRequest, type NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/rate-limit", () => ({ enforceAccountReadRateLimit: vi.fn(async () => null) }));

import { GET as startSignIn } from "@/app/api/auth/github/route";
import { GET as callback } from "@/app/api/auth/github/callback/route";
import { POST as signOut } from "@/app/api/auth/sign-out/route";
import { beginSignIn, createSession, getAuthConfig, isSameOrigin, readSession } from "../auth";

const SECRET = "a".repeat(32);
const user = { id: 7, login: "octocat" };
const github = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv("GITHUB_CLIENT_ID", "client");
  vi.stubEnv("GITHUB_CLIENT_SECRET", "hidden");
  vi.stubEnv("SESSION_SECRET", SECRET);
  vi.stubEnv("DATABASE_URL", "postgres://localhost/test");
  vi.stubGlobal("fetch", github);
  github.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("configuration", () => {
  it.each([
    ["GITHUB_CLIENT_ID", ""],
    ["GITHUB_CLIENT_SECRET", ""],
    ["SESSION_SECRET", "short"],
    ["DATABASE_URL", ""],
  ])("turns accounts off when %s is %j", async (name, value) => {
    vi.stubEnv(name, value);
    vi.stubEnv("NEON_DATABASE_URL", "");
    expect(getAuthConfig()).toBeNull();
    expect((await startSignIn()).status).toBe(404);
  });
});

describe("sessions", () => {
  it("accepts only its own unexpired, unchanged cookies", () => {
    const config = getAuthConfig()!;
    const cookie = createSession(user, config);
    expect(readSession(cookie, config)).toEqual(user);

    const [payload, mac] = cookie.split(".") as [string, string];
    const forged = Buffer.from(JSON.stringify({ exp: Date.now() + 1e9, data: { id: 1, login: "admin" } })).toString("base64url");
    for (const bad of [undefined, "", payload, `${forged}.${mac}`, `${payload}.`, `${payload}.${mac}.x`, `${payload}.AAAA`]) {
      expect(readSession(bad, config)).toBeNull();
    }
    expect(readSession(cookie, { ...config, sessionSecret: "b".repeat(32) })).toBeNull();
    // Signed by us, but for the sign-in attempt.
    expect(readSession(beginSignIn(config).cookie, config)).toBeNull();

    vi.useFakeTimers({ now: Date.now() + 31 * 24 * 60 * 60 * 1000 });
    expect(readSession(cookie, config)).toBeNull();
  });
});

describe("GitHub sign-in", () => {
  async function start() {
    const response = await startSignIn();
    return {
      url: new URL(response.headers.get("location")!),
      cookie: response.cookies.get("mv_oauth")!,
    };
  }
  const finish = (query: string, cookie?: string) =>
    callback(
      new NextRequest(`http://localhost/api/auth/github/callback?${query}`, {
        headers: cookie ? { cookie: `mv_oauth=${cookie}` } : {},
      })
    ) as Promise<NextResponse>;

  it("asks for no permissions and signs the person in", async () => {
    const { url, cookie } = await start();
    expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(url.searchParams.has("scope")).toBe(false);
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: "lax" });

    github
      .mockResolvedValueOnce(Response.json({ access_token: "token" }))
      .mockResolvedValueOnce(Response.json({ ...user, email: "private@example.com" }));
    const response = await finish(`code=abc&state=${url.searchParams.get("state")}`, cookie.value);

    expect(response.headers.get("location")).toBe("/editor");
    const session = response.cookies.get("mv_session")!;
    expect(session).toMatchObject({ httpOnly: true, sameSite: "lax" });
    expect(readSession(session.value, getAuthConfig()!)).toEqual(user);
    // Only the ID and login are kept.
    const stored = Buffer.from(session.value.split(".")[0]!, "base64url").toString();
    expect(stored).not.toMatch(/token|private/);

    const sent = JSON.parse(github.mock.calls[0]![1]!.body as string) as Record<string, string>;
    expect(sent).toMatchObject({ client_id: "client", client_secret: "hidden", code: "abc" });
    expect(createHash("sha256").update(sent.code_verifier!).digest("base64url")).toBe(url.searchParams.get("code_challenge"));
  });

  it("refuses an attempt that did not start in this browser, without asking GitHub", async () => {
    const mine = await start();
    const other = await start();
    const state = mine.url.searchParams.get("state");
    for (const response of [
      await finish(`code=abc&state=${state}`),
      await finish(`code=abc&state=${state}`, other.cookie.value),
      await finish(`error=access_denied&state=${state}`, mine.cookie.value),
    ]) {
      expect(response.headers.get("location")).toBe("/editor?signin=failed");
      expect(response.cookies.get("mv_session")).toBeUndefined();
    }
    expect(github).not.toHaveBeenCalled();
  });

  it("fails cleanly when GitHub refuses the code or is down", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const answer of [
      () => github.mockResolvedValueOnce(Response.json({ error: "bad_verification_code" })),
      () => github.mockRejectedValueOnce(new Error("offline")),
    ]) {
      const { url, cookie } = await start();
      answer();
      const response = await finish(`code=abc&state=${url.searchParams.get("state")}`, cookie.value);
      expect(response.headers.get("location")).toBe("/editor?signin=failed");
    }
  });
});

describe("requests from other sites", () => {
  it("are told apart by the browser's headers", () => {
    expect(isSameOrigin(new Headers({ "sec-fetch-site": "same-origin" }))).toBe(true);
    expect(isSameOrigin(new Headers({ "sec-fetch-site": "same-site" }))).toBe(false);
    expect(isSameOrigin(new Headers({ origin: "https://a.com", host: "a.com" }))).toBe(true);
    expect(isSameOrigin(new Headers({ origin: "https://evil.com", host: "a.com" }))).toBe(false);
    expect(isSameOrigin(new Headers({ host: "a.com" }))).toBe(false);
  });

  it("cannot sign people out", async () => {
    const request = (site: string) =>
      new NextRequest("http://localhost/api/auth/sign-out", { method: "POST", headers: { "sec-fetch-site": site } });
    expect((await signOut(request("cross-site"))).status).toBe(403);
    expect((await signOut(request("same-origin"))).cookies.get("mv_session")).toMatchObject({ value: "", maxAge: 0 });
  });
});
