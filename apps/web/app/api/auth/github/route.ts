import { NextResponse } from "next/server";
import { beginSignIn, cookieOptions, getAuthConfig, OAUTH_COOKIE, OAUTH_SECONDS } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET() {
  const config = getAuthConfig();
  if (!config) return NextResponse.json({ error: "Accounts are not set up" }, { status: 404 });
  const { url, cookie } = beginSignIn(config);
  const response = NextResponse.redirect(url, { status: 303, headers: { "cache-control": "no-store" } });
  response.cookies.set(OAUTH_COOKIE, cookie, cookieOptions(OAUTH_SECONDS));
  return response;
}
