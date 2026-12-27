import { randomBytes } from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { accountError, authorizeAccountChange } from "@/lib/account-request";
import { getPostgresExecutor } from "@/lib/kv";
import { keepProject, MAX_OWNED_PROJECTS } from "@/lib/owned-projects";
import { projectTitle } from "@/lib/project-title";
import { readRequestBodyWithLimit } from "@/lib/request-body";

const MAX_PROJECT_BODY_BYTES = 1024 * 1024;

const bodySchema = z.object({
  // Postgres text cannot hold a NUL character.
  markdown: z.string().min(1).refine((markdown) => !markdown.includes("\0")),
});

export async function POST(request: NextRequest) {
  const authorized = await authorizeAccountChange(request);
  if ("response" in authorized) return authorized.response;

  const body = await readRequestBodyWithLimit(request, MAX_PROJECT_BODY_BYTES);
  if (body.status === "too-large") return accountError("The project is larger than 1 MiB", 413);
  if (body.status === "unreadable") return accountError("Unable to read request body", 400);
  let json: unknown;
  try {
    json = JSON.parse(body.body);
  } catch {
    return accountError("Malformed JSON in request body", 400);
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) return accountError("Markdown is required", 400);

  const { markdown } = parsed.data;
  try {
    const projectId = await keepProject(await getPostgresExecutor(), {
      id: randomBytes(8).toString("base64url"),
      ownerId: authorized.user.id,
      title: projectTitle(markdown),
      markdown,
    });
    if (projectId === null) {
      return accountError(`You can keep up to ${MAX_OWNED_PROJECTS} projects. Delete one first.`, 409);
    }
    return NextResponse.json({ projectId }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    console.error("Error keeping project:", error);
    return accountError("Project storage is temporarily unavailable", 503);
  }
}
