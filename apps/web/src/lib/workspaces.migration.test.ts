// Real-SQL tests for migration 0021 (backend/supabase/migrations/
// 0021_workspace_limit_101.sql), executed against a real Postgres
// (PGlite — Postgres compiled to WASM, in-process, no server).
//
// The migration itself assumes migration 0001 already applied, and
// 0001 references auth.users, which does not exist in PGlite — so
// each test builds minimal stand-ins of the two 0001 tables 0021
// depends on (workspaces, social_accounts) with the same columns,
// types and FK shape, then executes the migration file VERBATIM.
// What is tested here is the actual SQL in the repo, not a copy.
//
// These tests never touch the live database and never apply the
// migration anywhere: the parent applies it via the Supabase
// dashboard SQL editor.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const MIGRATION_SQL = readFileSync(
  new URL(
    "../../../../backend/supabase/migrations/0021_workspace_limit_101.sql",
    import.meta.url,
  ),
  "utf8",
);

const USER_A = "11111111-1111-1111-1111-111111111111";
const USER_B = "22222222-2222-2222-2222-222222222222";
const USER_C = "33333333-3333-3333-3333-333333333333";

async function freshDbWithMigration(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    create table public.workspaces (
      id uuid primary key default gen_random_uuid(),
      name text not null,
      created_by uuid not null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
    create table public.social_accounts (
      id uuid primary key default gen_random_uuid(),
      workspace_id uuid not null references public.workspaces (id) on delete cascade,
      provider text not null,
      display_name text,
      status text not null default 'active',
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
  `);
  await db.exec(MIGRATION_SQL);
  return db;
}

async function insertWorkspace(
  db: PGlite,
  name: string,
  userId: string,
): Promise<void> {
  await db.query(
    "insert into public.workspaces (name, created_by) values ($1, $2)",
    [name, userId],
  );
}

describe("migration 0021 (real Postgres via PGlite)", () => {
  it(
    "101st insert for a user succeeds, 102nd raises workspace_limit_reached, other users unaffected",
    async () => {
      const db = await freshDbWithMigration();
      try {
        for (let i = 0; i < 101; i++) {
          await insertWorkspace(db, `WS ${i}`, USER_A);
        }
        await expect(
          insertWorkspace(db, "WS 101", USER_A),
        ).rejects.toThrow(/workspace_limit_reached/);
        // A second user starts from zero and is unaffected.
        await insertWorkspace(db, "Other user workspace", USER_B);
        const { rows } = await db.query<{ n: string }>(
          "select count(*)::text as n from public.workspaces where created_by = $1",
          [USER_B],
        );
        expect(rows[0]!.n).toBe("1");
      } finally {
        await db.close();
      }
    },
    60_000,
  );

  it(
    "duplicate workspace name per creator is rejected (trimmed, case-insensitive); same name for another creator is fine",
    async () => {
      const db = await freshDbWithMigration();
      try {
        await insertWorkspace(db, "Voice of Deen Dastaan", USER_A);
        await expect(
          insertWorkspace(db, "  voice of deen dastaan  ", USER_A),
        ).rejects.toThrow(/workspaces_creator_name_unique_idx/);
        await insertWorkspace(db, "Voice of Deen Dastaan", USER_B);
        await insertWorkspace(db, "মজার ধামাকা", USER_A);
        await expect(
          insertWorkspace(db, "মজার ধামাকা", USER_A),
        ).rejects.toThrow(/workspaces_creator_name_unique_idx/);
      } finally {
        await db.close();
      }
    },
    60_000,
  );

  it(
    "duplicate non-YouTube provider in one workspace is rejected, duplicate YouTube is allowed",
    async () => {
      const db = await freshDbWithMigration();
      try {
        await insertWorkspace(db, "Test Workspace", USER_A);
        const { rows } = await db.query<{ id: string }>(
          "select id from public.workspaces where created_by = $1 limit 1",
          [USER_A],
        );
        const wsId = rows[0]!.id;
        const addAccount = (provider: string) =>
          db.query(
            "insert into public.social_accounts (workspace_id, provider) values ($1, $2)",
            [wsId, provider],
          );
        await addAccount("facebook");
        await expect(addAccount("facebook")).rejects.toThrow(
          /social_accounts_one_per_platform_idx/,
        );
        // YouTube is exempt: Test Workspace legitimately holds two
        // (মজার ধামাকা + VoiceofDeenDastaan, v0.2.7 multi-channel).
        await addAccount("youtube");
        await addAccount("youtube");
        const { rows: yt } = await db.query<{ n: string }>(
          "select count(*)::text as n from public.social_accounts where workspace_id = $1 and provider = 'youtube'",
          [wsId],
        );
        expect(yt[0]!.n).toBe("2");
      } finally {
        await db.close();
      }
    },
    60_000,
  );

  it(
    "description column exists with default '' and is updatable",
    async () => {
      const db = await freshDbWithMigration();
      try {
        await insertWorkspace(db, "With description", USER_A);
        const { rows } = await db.query<{ description: string }>(
          "select description from public.workspaces where created_by = $1",
          [USER_A],
        );
        expect(rows[0]!.description).toBe("");
        await db.query(
          "update public.workspaces set description = $1 where created_by = $2",
          ["My channel hub", USER_A],
        );
        const { rows: after } = await db.query<{ description: string }>(
          "select description from public.workspaces where created_by = $1",
          [USER_A],
        );
        expect(after[0]!.description).toBe("My channel hub");
      } finally {
        await db.close();
      }
    },
    60_000,
  );

  it(
    "migration does NOT abort when pre-existing duplicate names / accounts exist (DO-block NOTICE + continue)",
    async () => {
      const db = new PGlite();
      try {
        await db.exec(`
          create table public.workspaces (
            id uuid primary key default gen_random_uuid(),
            name text not null,
            created_by uuid not null,
            created_at timestamptz not null default now(),
            updated_at timestamptz not null default now()
          );
          create table public.social_accounts (
            id uuid primary key default gen_random_uuid(),
            workspace_id uuid not null references public.workspaces (id) on delete cascade,
            provider text not null,
            display_name text,
            status text not null default 'active',
            created_at timestamptz not null default now(),
            updated_at timestamptz not null default now()
          );
        `);
        // Pre-existing duplicates that would break naive unique indexes.
        await insertWorkspace(db, "Dup Name", USER_C);
        await insertWorkspace(db, "  dup name ", USER_C);
        const { rows } = await db.query<{ id: string }>(
          "select id from public.workspaces where created_by = $1 limit 1",
          [USER_C],
        );
        const wsId = rows[0]!.id;
        await db.query(
          "insert into public.social_accounts (workspace_id, provider) values ($1, 'facebook'), ($1, 'facebook')",
          [wsId],
        );
        // Must resolve, not throw — the rest of the migration (limit
        // trigger, description column) still lands.
        await expect(db.exec(MIGRATION_SQL)).resolves.toBeDefined();
        const { rows: desc } = await db.query<{ description: string }>(
          "select description from public.workspaces limit 1",
        );
        expect(desc).toHaveLength(1);
        expect(desc[0]!.description).toBe("");
        // The limit trigger still landed despite the skipped indexes,
        // and ordinary inserts still work (only 2 workspaces exist,
        // far below the limit).
        const { rows: trig } = await db.query(
          "select tgname from pg_trigger where tgname = 'enforce_workspace_limit'",
        );
        expect(trig).toHaveLength(1);
        await insertWorkspace(db, "One more", USER_C);
        const { rows: count } = await db.query<{ n: string }>(
          "select count(*)::text as n from public.workspaces where created_by = $1",
          [USER_C],
        );
        expect(count[0]!.n).toBe("3");
      } finally {
        await db.close();
      }
    },
    60_000,
  );
});
