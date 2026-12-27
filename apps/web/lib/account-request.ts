import "server-only";

import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { getAuthConfig, isSameOrigin, readSession, SESSION_COOKIE, type SessionUser } from "@/lib/auth";
import { enforceAccountWriteRateLimit } from "@/lib/rate-limit";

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
