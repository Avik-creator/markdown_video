import { NextResponse, type NextRequest } from "next/server";
import { cookieOptions, isSameOrigin, SESSION_COOKIE } from "@/lib/auth";

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request.headers)) {
    return NextResponse.json({ error: "Cross-site request refused" }, { status: 403 });
  }
  const response = NextResponse.json({ signedOut: true });
  response.cookies.set(SESSION_COOKIE, "", cookieOptions(0));
  return response;
}
