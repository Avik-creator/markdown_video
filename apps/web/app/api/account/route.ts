import { NextResponse, type NextRequest } from "next/server";
import { accountError, getSessionUser } from "@/lib/account-request";
import { getAuthConfig } from "@/lib/auth";
import { getPostgresExecutor } from "@/lib/kv";
import { listOwnedProjects, MAX_OWNED_PROJECTS } from "@/lib/owned-projects";
import { enforceAccountReadRateLimit } from "@/lib/rate-limit";

const noStore = { headers: { "cache-control": "no-store" } };

/** Who is signed in, and the projects they keep. */
export async function GET(request: NextRequest) {
  if (!getAuthConfig()) return NextResponse.json({ available: false }, noStore);
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ available: true, user: null }, noStore);

  const limited = await enforceAccountReadRateLimit(request);
  if (limited) return limited;
  try {
    const projects = await listOwnedProjects(await getPostgresExecutor(), user.id);
    return NextResponse.json(
      { available: true, user: { login: user.login }, projects, limit: MAX_OWNED_PROJECTS },
      noStore
    );
  } catch (error) {
    console.error("Error listing projects:", error);
    return accountError("Project storage is temporarily unavailable", 503);
  }
}
