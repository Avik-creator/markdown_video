import "server-only";

import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import { z } from "zod";
import { getKvBackend } from "@/lib/kv";

/**
 * Optional GitHub sign-in. A session is a signed cookie holding the GitHub
 * user, so nothing about people is stored apart from the projects they keep.
 * GitHub's access token is used once, to ask who signed in, and thrown away.
 */

export const SESSION_COOKIE = "mv_session";
export const OAUTH_COOKIE = "mv_oauth";
export const SESSION_SECONDS = 30 * 24 * 60 * 60;
export const OAUTH_SECONDS = 10 * 60;

const MIN_SECRET_LENGTH = 32;
const GITHUB_TIMEOUT_MS = 10_000;

const sessionSchema = z.object({ id: z.number().int().positive(), login: z.string().min(1) });
const oauthSchema = z.object({ state: z.string().min(1), verifier: z.string().min(1) });
const signedSchema = z.object({ exp: z.number(), data: z.unknown() });

export type SessionUser = z.infer<typeof sessionSchema>;

interface AuthConfig {
  clientId: string;
  clientSecret: string;
  sessionSecret: string;
}

/** Null unless everything accounts need is set up; kept projects need Postgres. */
export function getAuthConfig(): AuthConfig | null {
  const clientId = process.env.GITHUB_CLIENT_ID;
  const clientSecret = process.env.GITHUB_CLIENT_SECRET;
  const sessionSecret = process.env.SESSION_SECRET;
  if (!clientId || !clientSecret || !sessionSecret) return null;
  if (sessionSecret.length < MIN_SECRET_LENGTH || getKvBackend() !== "postgres") return null;
  return { clientId, clientSecret, sessionSecret };
}

export function cookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    // Lax, because GitHub sends people back with a cross-site navigation.
    sameSite: "lax" as const,
    path: "/",
    maxAge,
  };
}

/** `purpose` keeps a cookie made for one use from being accepted for another. */
function signature(purpose: string, payload: string, secret: string) {
  return createHmac("sha256", secret).update(`${purpose}\n${payload}`).digest();
}

function seal(purpose: string, data: unknown, seconds: number, secret: string) {
  const exp = Date.now() + seconds * 1000;
  const payload = Buffer.from(JSON.stringify({ exp, data })).toString("base64url");
  return `${payload}.${signature(purpose, payload, secret).toString("base64url")}`;
}

function unseal<T>(purpose: string, token: string | undefined, schema: z.ZodType<T>, secret: string): T | null {
  const [payload, mac, ...rest] = token?.split(".") ?? [];
  if (!payload || !mac || rest.length > 0) return null;
  const expected = signature(purpose, payload, secret);
  const actual = Buffer.from(mac, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const { exp, data } = signedSchema.parse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
    return exp > Date.now() ? schema.parse(data) : null;
  } catch {
    return null;
  }
}

export function createSession(user: SessionUser, config: AuthConfig) {
  return seal("session", user, SESSION_SECONDS, config.sessionSecret);
}

export function readSession(cookie: string | undefined, config: AuthConfig): SessionUser | null {
  return unseal("session", cookie, sessionSchema, config.sessionSecret);
}

/** Where to send someone to sign in, and the cookie that proves they came from here. */
export function beginSignIn(config: AuthConfig) {
  const state = randomBytes(24).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const url = new URL("https://github.com/login/oauth/authorize");
  // No scope: public profile only. No redirect_uri: GitHub uses the registered one.
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", createHash("sha256").update(verifier).digest("base64url"));
  url.searchParams.set("code_challenge_method", "S256");
  return {
    url: url.toString(),
    cookie: seal("oauth", { state, verifier }, OAUTH_SECONDS, config.sessionSecret),
  };
}

/** Finish signing in. Null when the attempt did not start in this browser. */
export async function completeSignIn(
  { code, state, cookie }: { code: string | null; state: string | null; cookie: string | undefined },
  config: AuthConfig
): Promise<SessionUser | null> {
  const attempt = unseal("oauth", cookie, oauthSchema, config.sessionSecret);
  if (!attempt || !code || state !== attempt.state) return null;

  const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code,
      code_verifier: attempt.verifier,
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
  });
  // GitHub reports a used or expired code with status 200 and no token.
  const token = z.object({ access_token: z.string().min(1) }).safeParse(await tokenResponse.json());
  if (!token.success) return null;

  const userResponse = await fetch("https://api.github.com/user", {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token.data.access_token}`,
      "user-agent": "markdown-video",
    },
    cache: "no-store",
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
  });
  if (!userResponse.ok) throw new Error(`GitHub answered HTTP ${userResponse.status} for the user`);
  return sessionSchema.parse(await userResponse.json());
}

/** True for requests made by this site's own pages. */
export function isSameOrigin(headers: Pick<Headers, "get">) {
  const site = headers.get("sec-fetch-site");
  if (site !== null) return site === "same-origin";
  try {
    return new URL(headers.get("origin") ?? "").host === headers.get("host");
  } catch {
    return false;
  }
}
