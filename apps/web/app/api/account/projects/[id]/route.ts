import { NextResponse, type NextRequest } from "next/server";
import { accountError, authorizeAccountChange, readProjectBody } from "@/lib/account-request";
import { getPostgresExecutor } from "@/lib/kv";
import { deleteOwnedProject, updateOwnedProject } from "@/lib/owned-projects";
import { projectTitle } from "@/lib/project-title";

type Context = { params: Promise<{ id: string }> };

/** Replace a saved project's script. Its links show the new one from then on. */
export async function PUT(request: NextRequest, { params }: Context) {
  const authorized = await authorizeAccountChange(request);
  if ("response" in authorized) return authorized.response;
  const body = await readProjectBody(request);
  if ("response" in body) return body.response;
  const { id } = await params;
  try {
    const updated = await updateOwnedProject(await getPostgresExecutor(), {
      id,
      ownerId: authorized.user.id,
      title: projectTitle(body.markdown),
      markdown: body.markdown,
    });
    return updated ? NextResponse.json({ projectId: id }) : accountError("Project not found", 404);
  } catch (error) {
    console.error("Error updating project:", error);
    return accountError("Project storage is temporarily unavailable", 503);
  }
}

export async function DELETE(request: NextRequest, { params }: Context) {
  const authorized = await authorizeAccountChange(request);
  if ("response" in authorized) return authorized.response;
  const { id } = await params;
  try {
    const deleted = await deleteOwnedProject(await getPostgresExecutor(), authorized.user.id, id);
    return deleted ? NextResponse.json({ deleted }) : accountError("Project not found", 404);
  } catch (error) {
    console.error("Error deleting project:", error);
    return accountError("Project storage is temporarily unavailable", 503);
  }
}
