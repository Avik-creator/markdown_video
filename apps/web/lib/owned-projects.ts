import type { PgQueryExecutor } from "@/lib/kv-postgres";

/** Projects people save to their account. They stay until their owner deletes them. */

export const MAX_OWNED_PROJECTS = 50;

export interface OwnedProject {
  id: string;
  title: string;
  updatedAt: string;
}

export async function readOwnedMarkdown(execute: PgQueryExecutor, id: string): Promise<string | null> {
  const [row] = await execute(`SELECT markdown FROM owned_projects WHERE id = $1`, [id]);
  return typeof row?.markdown === "string" ? row.markdown : null;
}

export async function listOwnedProjects(execute: PgQueryExecutor, ownerId: number): Promise<OwnedProject[]> {
  const rows = await execute(
    `SELECT id, title, (extract(epoch FROM updated_at) * 1000)::float8 AS updated_ms
     FROM owned_projects WHERE owner_id = $1 ORDER BY updated_at DESC, id`,
    [ownerId]
  );
  return rows.map((row) => ({
    id: String(row.id),
    title: String(row.title),
    updatedAt: new Date(Number(row.updated_ms)).toISOString(),
  }));
}

interface ProjectContent {
  id: string;
  ownerId: number;
  title: string;
  markdown: string;
}

/**
 * Save a new project. False when the owner already has the most projects
 * allowed; two simultaneous requests may exceed that by one, which is harmless.
 */
export async function createOwnedProject(
  execute: PgQueryExecutor,
  { id, ownerId, title, markdown }: ProjectContent
): Promise<boolean> {
  const rows = await execute(
    `INSERT INTO owned_projects (id, owner_id, title, markdown)
     SELECT $1::text, $2::bigint, $3::text, $4::text
     WHERE (SELECT count(*) FROM owned_projects WHERE owner_id = $2::bigint) < $5::integer
     RETURNING id`,
    [id, ownerId, title, markdown, MAX_OWNED_PROJECTS]
  );
  return rows.length > 0;
}

/** False when the project does not exist or belongs to someone else. */
export async function updateOwnedProject(
  execute: PgQueryExecutor,
  { id, ownerId, title, markdown }: ProjectContent
): Promise<boolean> {
  const rows = await execute(
    `UPDATE owned_projects SET title = $3, markdown = $4, updated_at = now()
     WHERE id = $1 AND owner_id = $2 RETURNING id`,
    [id, ownerId, title, markdown]
  );
  return rows.length > 0;
}

/** False when the project does not exist or belongs to someone else. */
export async function deleteOwnedProject(execute: PgQueryExecutor, ownerId: number, id: string): Promise<boolean> {
  const rows = await execute(
    `DELETE FROM owned_projects WHERE id = $1 AND owner_id = $2 RETURNING id`,
    [id, ownerId]
  );
  return rows.length > 0;
}
