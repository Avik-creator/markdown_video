import { kvExtend, kvGet, kvSet } from "@/lib/kv";
import {
  parseProjectJson,
  parseProjectMarkdown,
  serializeProjectMarkdown,
} from "@/lib/project-storage";

/**
 * How long a shared project is kept after it was last opened. Links and embeds
 * in use therefore keep working, while forgotten ones are cleaned up.
 */
export const PROJECT_TTL_DAYS = 90;
const PROJECT_TTL_SECONDS = PROJECT_TTL_DAYS * 24 * 60 * 60;

const projectKey = (id: string) => `project:${id}`;

export async function saveProject(id: string, markdown: string): Promise<void> {
  // The versioned wrapper keeps documents that are valid JSON themselves
  // (such as `42`) intact; see lib/project-storage.
  await kvSet(
    projectKey(id),
    JSON.stringify(serializeProjectMarkdown(markdown)),
    PROJECT_TTL_SECONDS
  );
}

/** Load a project and restart its lifetime. Null when it does not exist. */
export async function openProject(id: string): Promise<string | null> {
  const stored = await kvGet(projectKey(id));
  const markdown = stored === null ? null : parseProjectMarkdown(parseProjectJson(stored));
  if (markdown === null) return null;
  try {
    await kvExtend(projectKey(id), PROJECT_TTL_SECONDS);
  } catch (error) {
    // The project was read; a later visit can renew it.
    console.warn("Could not renew a shared project:", error);
  }
  return markdown;
}
