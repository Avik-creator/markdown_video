import { NextResponse, type NextRequest } from "next/server";
import { accountError, authorizeAccountChange } from "@/lib/account-request";
import { getPostgresExecutor } from "@/lib/kv";
import { deleteOwnedProject } from "@/lib/owned-projects";

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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
