/** The account routes with their real SQL. Runs when KV_TEST_POSTGRES_URL is set. */
import { NextRequest } from "next/server";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bootstrapPostgresKv, type PgQueryExecutor } from "../kv-postgres";

const connectionString = process.env.KV_TEST_POSTGRES_URL;
const state = vi.hoisted(() => ({
  cookie: undefined as string | undefined,
  execute: undefined as PgQueryExecutor | undefined,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => (state.cookie ? { value: state.cookie } : undefined) }),
}));
vi.mock("@/lib/kv", () => ({
  getKvBackend: () => "postgres",
  getPostgresExecutor: async () => state.execute,
  kvGet: async () => null,
  kvExtend: vi.fn(),
  kvSet: vi.fn(),
}));
vi.mock("@/lib/rate-limit", () => ({
  enforceAccountReadRateLimit: async () => null,
  enforceAccountWriteRateLimit: async () => null,
}));

import { GET as getAccount } from "@/app/api/account/route";
import { POST as keep } from "@/app/api/account/projects/route";
import { DELETE as remove, PUT as update } from "@/app/api/account/projects/[id]/route";
import { createSession, getAuthConfig } from "../auth";
import { MAX_OWNED_PROJECTS } from "../owned-projects";
import { openProject } from "../projects";

let pool: pg.Pool;

function signIn(id: number | null) {
  state.cookie = id === null ? undefined : createSession({ id, login: `user${id}` }, getAuthConfig()!);
}
function request(method: string, body?: unknown, site = "same-origin") {
  return new NextRequest("http://localhost/api/account/projects", {
    method,
    headers: { "sec-fetch-site": site },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const script = (text: string) => `!scene\n!text\n${text}\n`;
async function keepScript(markdown: string) {
  const response = await keep(request("POST", { markdown }));
  expect(response.status).toBe(200);
  return ((await response.json()) as { projectId: string }).projectId;
}
const updateProject = (id: string, markdown: string) =>
  update(request("PUT", { markdown }), { params: Promise.resolve({ id }) });
const removeProject = (id: string) => remove(request("DELETE"), { params: Promise.resolve({ id }) });
async function account() {
  return (await (await getAccount(request("GET"))).json()) as {
    available: boolean;
    user: { login: string } | null;
    projects?: Array<{ id: string; title: string; updatedAt: string }>;
  };
}

describe.skipIf(!connectionString)("account projects", () => {
  beforeAll(async () => {
    vi.stubEnv("GITHUB_CLIENT_ID", "client");
    vi.stubEnv("GITHUB_CLIENT_SECRET", "hidden");
    vi.stubEnv("SESSION_SECRET", "s".repeat(32));
    // Its own schema: the other Postgres suite drops shared tables while this runs.
    const setup = new pg.Client({ connectionString });
    await setup.connect();
    await setup.query("DROP SCHEMA IF EXISTS account_projects_test CASCADE; CREATE SCHEMA account_projects_test");
    await setup.end();
    pool = new pg.Pool({ connectionString, options: "-c search_path=account_projects_test" });
    state.execute = async (text, params) =>
      (await pool.query(text, params as unknown[])).rows as Array<Record<string, unknown>>;
    // The table as first released, with a project in it.
    await pool.query(`CREATE TABLE owned_projects (id text PRIMARY KEY, owner_id bigint NOT NULL, title text NOT NULL,
        markdown text NOT NULL, content_hash bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (owner_id, content_hash));
      INSERT INTO owned_projects VALUES ('firstrelease', 9, 'Old', 'old script', '\\x00')`);
    await bootstrapPostgresKv(state.execute);
    await bootstrapPostgresKv(state.execute);
    signIn(9);
    expect((await account()).projects).toMatchObject([{ id: "firstrelease", title: "Old" }]);
  });
  beforeEach(async () => {
    await pool.query("DELETE FROM owned_projects");
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await pool.query("DROP SCHEMA account_projects_test CASCADE");
    await pool.end();
  });

  it("keeps, lists, opens and deletes a project", async () => {
    signIn(1);
    const markdown = script("Launch — größer 🎉");
    const id = await keepScript(markdown);

    const { user, projects } = await account();
    expect(user).toEqual({ login: "user1" });
    expect(projects).toMatchObject([{ id, title: "Launch — größer 🎉" }]);
    expect(Math.abs(Date.parse(projects![0]!.updatedAt) - Date.now())).toBeLessThan(60_000);

    // Anyone with the link can open it, signed in or not.
    signIn(null);
    expect(await openProject(id)).toBe(markdown);

    signIn(1);
    expect((await removeProject(id)).status).toBe(200);
    expect(await openProject(id)).toBeNull();
    expect((await account()).projects).toEqual([]);
  });

  it("saves changes to the same project, and lists the latest first", async () => {
    signIn(1);
    const id = await keepScript(script("Draft"));
    const other = await keepScript(script("Other"));
    // The same text as another project is fine.
    expect((await updateProject(id, script("Other"))).status).toBe(200);
    expect((await updateProject(id, script("Final"))).status).toBe(200);
    expect(await openProject(id)).toBe(script("Final"));
    expect((await account()).projects).toMatchObject([{ id, title: "Final" }, { id: other, title: "Other" }]);
  });

  it("keeps people out of each other's accounts", async () => {
    signIn(1);
    const id = await keepScript(script("Mine"));
    signIn(2);
    expect((await account()).projects).toEqual([]);
    expect((await removeProject(id)).status).toBe(404);
    expect((await updateProject(id, script("Taken over"))).status).toBe(404);
    expect(await openProject(id)).toBe(script("Mine"));
  });

  it("refuses changes from signed-out people and other sites", async () => {
    signIn(null);
    expect(await account()).toEqual({ available: true, user: null });
    expect((await keep(request("POST", { markdown: script("x") }))).status).toBe(401);
    expect((await removeProject("abcdefghijk")).status).toBe(401);
    signIn(1);
    expect((await keep(request("POST", { markdown: script("x") }, "cross-site"))).status).toBe(403);
  });

  it("rejects invalid and oversized projects", async () => {
    signIn(1);
    expect((await keep(request("POST", { markdown: "" }))).status).toBe(400);
    expect((await keep(request("POST", { markdown: "a\0b" }))).status).toBe(400);
    expect((await keep(request("POST", { markdown: "x".repeat(1024 * 1024) }))).status).toBe(413);
  });

  it("limits how many projects one account keeps", async () => {
    signIn(1);
    let last = "";
    for (let index = 0; index < MAX_OWNED_PROJECTS; index += 1) last = await keepScript(script(`Project ${index}`));
    expect((await keep(request("POST", { markdown: script("One more") }))).status).toBe(409);
    expect((await updateProject(last, script("Changed"))).status).toBe(200);
    await removeProject(last);
    await keepScript(script("One more"));
  });
});
