import { randomBytes } from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import { accountError, authorizeAccountChange, readProjectBody } from "@/lib/account-request";
import { getPostgresExecutor } from "@/lib/kv";
import { createOwnedProject, MAX_OWNED_PROJECTS } from "@/lib/owned-projects";
import { projectTitle } from "@/lib/project-title";

/** Save a new project. */
export async function POST(request: NextRequest) {
  const authorized = await authorizeAccountChange(request);
  if ("response" in authorized) return authorized.response;
  const body = await readProjectBody(request);
  if ("response" in body) return body.response;

  const id = randomBytes(8).toString("base64url");
  try {
    const created = await createOwnedProject(await getPostgresExecutor(), {
      id,
      ownerId: authorized.user.id,
      title: projectTitle(body.markdown),
      markdown: body.markdown,
    });
    if (!created) {
      return accountError(`You can save up to ${MAX_OWNED_PROJECTS} projects. Delete one first.`, 409);
    }
    return NextResponse.json({ projectId: id });
  } catch (error) {
    console.error("Error saving project:", error);
    return accountError("Project storage is temporarily unavailable", 503);
  }
}
