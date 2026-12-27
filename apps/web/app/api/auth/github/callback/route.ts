import { NextResponse, type NextRequest } from "next/server";
import {
  completeSignIn,
  cookieOptions,
  createSession,
  getAuthConfig,
  OAUTH_COOKIE,
  SESSION_COOKIE,
  SESSION_SECONDS,
} from "@/lib/auth";
import { enforceAccountReadRateLimit } from "@/lib/rate-limit";

export async function GET(request: NextRequest) {
  const config = getAuthConfig();
  if (!config) return NextResponse.json({ error: "Accounts are not set up" }, { status: 404 });
  const limited = await enforceAccountReadRateLimit(request);
  if (limited) return limited;

  const user = await completeSignIn(
    {
      code: request.nextUrl.searchParams.get("code"),
      state: request.nextUrl.searchParams.get("state"),
      cookie: request.cookies.get(OAUTH_COOKIE)?.value,
    },
    config
  ).catch((error: unknown) => {
    console.error("GitHub sign-in failed:", error);
    return null;
  });

  const response = new NextResponse(null, {
    status: 303,
    headers: { location: user ? "/signed-in" : "/signed-in?failed=1", "cache-control": "no-store" },
  });
  response.cookies.set(OAUTH_COOKIE, "", cookieOptions(0));
  if (user) response.cookies.set(SESSION_COOKIE, createSession(user, config), cookieOptions(SESSION_SECONDS));
  return response;
}
