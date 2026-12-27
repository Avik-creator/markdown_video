import type { PgQueryExecutor } from "@/lib/kv-postgres";

/** Projects people keep in their account. They stay until their owner deletes them. */

export const MAX_OWNED_PROJECTS = 50;

export interface OwnedProject {
  id: string;
  title: string;
  createdAt: string;
}

export async function readOwnedMarkdown(execute: PgQueryExecutor, id: string): Promise<string | null> {
  const [row] = await execute(`SELECT markdown FROM owned_projects WHERE id = $1`, [id]);
  return typeof row?.markdown === "string" ? row.markdown : null;
}

export async function listOwnedProjects(execute: PgQueryExecutor, ownerId: number): Promise<OwnedProject[]> {
  const rows = await execute(
    `SELECT id, title, (extract(epoch FROM created_at) * 1000)::float8 AS created_ms
     FROM owned_projects WHERE owner_id = $1 ORDER BY created_at DESC, id`,
    [ownerId]
  );
  return rows.map((row) => ({
    id: String(row.id),
    title: String(row.title),
    createdAt: new Date(Number(row.created_ms)).toISOString(),
  }));
}

/**
 * Keep a project and return its ID. Keeping the same script twice gives the
 * same ID. Null when the owner already has the most projects allowed; two
 * simultaneous requests may exceed that by one, which is harmless.
 */
export async function keepProject(
  execute: PgQueryExecutor,
  { id, ownerId, title, markdown }: { id: string; ownerId: number; title: string; markdown: string }
): Promise<string | null> {
  const [row] = await execute(
    `INSERT INTO owned_projects (id, owner_id, title, markdown, content_hash)
     SELECT $1::text, $2::bigint, $3::text, $4::text, sha256(convert_to($4::text, 'UTF8'))
     WHERE (SELECT count(*) FROM owned_projects WHERE owner_id = $2::bigint) < $5::integer
        OR EXISTS (
          SELECT 1 FROM owned_projects
          WHERE owner_id = $2::bigint AND content_hash = sha256(convert_to($4::text, 'UTF8'))
        )
     ON CONFLICT (owner_id, content_hash) DO UPDATE SET title = EXCLUDED.title
     RETURNING id`,
    [id, ownerId, title, markdown, MAX_OWNED_PROJECTS]
  );
  return typeof row?.id === "string" ? row.id : null;
}

/** False when the project does not exist or belongs to someone else. */
export async function deleteOwnedProject(execute: PgQueryExecutor, ownerId: number, id: string): Promise<boolean> {
  const rows = await execute(
    `DELETE FROM owned_projects WHERE id = $1 AND owner_id = $2 RETURNING id`,
    [id, ownerId]
  );
  return rows.length > 0;
}
