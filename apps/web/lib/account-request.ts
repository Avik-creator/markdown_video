import "server-only";

import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getAuthConfig, isSameOrigin, readSession, SESSION_COOKIE, type SessionUser } from "@/lib/auth";
import { enforceAccountWriteRateLimit } from "@/lib/rate-limit";
import { readRequestBodyWithLimit } from "@/lib/request-body";

export function accountError(error: string, status: number) {
  return NextResponse.json({ error }, { status, headers: { "cache-control": "no-store" } });
}

export async function getSessionUser(): Promise<SessionUser | null> {
  const config = getAuthConfig();
  return config && readSession((await cookies()).get(SESSION_COOKIE)?.value, config);
}

/** The signed-in user behind a change, or the response that refuses it. */
export async function authorizeAccountChange(
  request: NextRequest
): Promise<{ user: SessionUser } | { response: Response }> {
  if (!getAuthConfig()) return { response: accountError("Accounts are not set up", 404) };
  if (!isSameOrigin(request.headers)) return { response: accountError("Cross-site request refused", 403) };
  const limited = await enforceAccountWriteRateLimit(request);
  if (limited) return { response: limited };
  const user = await getSessionUser();
  return user ? { user } : { response: accountError("Sign in first", 401) };
}

const MAX_PROJECT_BODY_BYTES = 1024 * 1024;

const projectBodySchema = z.object({
  // Postgres text cannot hold a NUL character.
  markdown: z.string().min(1).refine((markdown) => !markdown.includes("\0")),
});

export async function readProjectBody(request: NextRequest): Promise<{ markdown: string } | { response: Response }> {
  const body = await readRequestBodyWithLimit(request, MAX_PROJECT_BODY_BYTES);
  if (body.status === "too-large") return { response: accountError("The project is larger than 1 MiB", 413) };
  if (body.status === "unreadable") return { response: accountError("Unable to read request body", 400) };
  try {
    const parsed = projectBodySchema.safeParse(JSON.parse(body.body));
    return parsed.success ? parsed.data : { response: accountError("The project is empty or not valid text", 400) };
  } catch {
    return { response: accountError("Malformed JSON in request body", 400) };
  }
}
