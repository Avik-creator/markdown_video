import { randomBytes } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  enforceProjectReadRateLimit,
  enforceProjectWriteRateLimit,
  type RateLimitRequestLike,
} from "@/lib/rate-limit";
import { KV_CONFIGURATION_MESSAGE, isKvConfigured } from "@/lib/kv";
import { openProject, saveProject } from "@/lib/projects";
import { readRequestBodyWithLimit } from "@/lib/request-body";

const MAX_PROJECT_BODY_BYTES = 1024 * 1024; // 1 MiB
const RETRY_AFTER_SECONDS = "30";

const createProjectSchema = z.object({
  markdown: z.string().min(1),
});

// Project IDs are generated with randomBytes(8).toString("base64url"), which
// always produces 11 URL-safe characters.
const projectIdSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/);

function storageNotConfiguredResponse() {
  return NextResponse.json(
    { error: KV_CONFIGURATION_MESSAGE },
    {
      status: 503,
      headers: { "Retry-After": RETRY_AFTER_SECONDS },
    }
  );
}

function storageOperationUnavailableResponse() {
  return NextResponse.json(
    { error: "Project storage is temporarily unavailable" },
    {
      status: 503,
      headers: { "Retry-After": RETRY_AFTER_SECONDS },
    }
  );
}

function requestTooLargeResponse() {
  return NextResponse.json(
    { error: "Request body is too large. The maximum size is 1 MiB." },
    { status: 413 }
  );
}

async function preExecutionErrorResponse(
  request: NextRequest,
  enforceRateLimit: (request: RateLimitRequestLike) => Promise<Response | null>
) {
  if (!isKvConfigured()) {
    return storageNotConfiguredResponse();
  }

  return enforceRateLimit(request);
}

export async function POST(request: NextRequest) {
  // Writes use the dedicated per-hour write policy, enforced before any body
  // reading or storage so rejected requests cost no bandwidth or Redis space.
  const preExecutionError = await preExecutionErrorResponse(
    request,
    enforceProjectWriteRateLimit
  );
  if (preExecutionError) {
    return preExecutionError;
  }

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > MAX_PROJECT_BODY_BYTES) {
      return requestTooLargeResponse();
    }
  }

  const bodyResult = await readRequestBodyWithLimit(request, MAX_PROJECT_BODY_BYTES);
  if (bodyResult.status === "too-large") {
    return requestTooLargeResponse();
  }
  if (bodyResult.status === "unreadable") {
    return NextResponse.json({ error: "Unable to read request body" }, { status: 400 });
  }
  const rawBody = bodyResult.body;

  let jsonBody: unknown;
  try {
    jsonBody = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Malformed JSON in request body" }, { status: 400 });
  }

  const parsedBody = createProjectSchema.safeParse(jsonBody);
  if (!parsedBody.success) {
    return NextResponse.json({ error: "Markdown is required" }, { status: 400 });
  }

  // Generate a unique project ID
  const projectId = randomBytes(8).toString("base64url");

  try {
    await saveProject(projectId, parsedBody.data.markdown);
  } catch (error) {
    console.error("Error storing project:", error);
    return storageOperationUnavailableResponse();
  }

  return NextResponse.json({ projectId });
}

export async function GET(request: NextRequest) {
  const preExecutionError = await preExecutionErrorResponse(
    request,
    enforceProjectReadRateLimit
  );
  if (preExecutionError) {
    return preExecutionError;
  }

  const searchParams = request.nextUrl.searchParams;
  const projectId = searchParams.get("id");

  if (!projectId) {
    return NextResponse.json({ error: "Project ID is required" }, { status: 400 });
  }

  const parsedProjectId = projectIdSchema.safeParse(projectId);
  if (!parsedProjectId.success) {
    return NextResponse.json({ error: "Invalid project ID" }, { status: 400 });
  }

  let markdown: string | null;
  try {
    markdown = await openProject(parsedProjectId.data);
  } catch (error) {
    console.error("Error retrieving project from storage:", error);
    return storageOperationUnavailableResponse();
  }
  if (markdown === null) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }

  return NextResponse.json({ markdown });
}
