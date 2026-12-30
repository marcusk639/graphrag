# Plan 3: Per-source access list (`source_acl` mode) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A source can carry one access list for all of its documents, enforced by the same `aclPredicate` every search, document and graph read already calls, so Plan 6 can mirror a repo's read permissions with one read per repo per refresh.

**Architecture:** D-39's `acl_mode` enum gains a third value, `source_acl`. A source in that mode (`sources.source_acl = true`) holds its principals in a new `source_acl_entries` table, and every one of its documents carries `acl_mode = 'source_acl'`, moved by the same lock protocol D-39 uses for `document` mode. `aclPredicate` gains one branch that admits such a document when the caller's principals intersect **its own source's** entries, so every existing read path, and Plan 1's graph reads, inherit it without change. Entries have two origins: `connector` (replaced wholesale by each permission read; fail closed) and `admin` (explicit grants, such as a headless agent, that a connector read never removes). `rag.refresh_acls` gains a per-source path that calls a new optional `Connector.readSourceAcl()` once per source.

**Not in this plan:** the git connector and its `readSourceAcl` for GitHub and Azure DevOps, and the D-39 fidelity suite's git cases (Plan 6). The code-tool identity rule, admin static tokens on code tools, and a principal kind for headless apps (Plan 4 and Plan 7; admin entries here accept the existing `user:`, `group:` and `tenant:` kinds). A web UI or MCP tool for the list: D-39 enforcement has neither, so admins use the API. Hiding a source's **name** in `GET /sources`, MCP `list_sources` and the web picker from a caller not on its list (open question below; names follow the admin grant, as today). Per-ACL-group summaries (Plan 10).

**Tech Stack:** TypeScript 5.9, Node ≥22.12, pnpm 9.12, Vitest 4, Drizzle ORM 0.45 with hand-written SQL migrations, Fastify 5 + zod, pg-boss 12, Postgres 16 (`pgvector/pgvector:pg16` locally).

**Spec:** `~/dev/graphrag/docs/superpowers/specs/2026-12-28-graphrag-design.md` (§4 retrieval filters, §6 item 4 "A per-source access list extends D-39", "Principals", "Fail closed", "Freshness"; §10 "Repo permissions need nothing extra"; §13 leak test; §14 step 1). generic-rag D-39 (`docs/architecture/DECISIONS.md`). Plan index: `docs/superpowers/plans/2026-12-28-graphrag-plan-index.md`.

## Global Constraints

- **Worktree and branch.** Baseline is generic-rag `origin/main`. Another session holds `~/dev/generic-rag`; never check out, stage or edit there. Create the worktree with:
  `git -C ~/dev/generic-rag fetch origin && git -C ~/dev/generic-rag worktree add ~/dev/generic-rag-source-acl -b feat/source-acl origin/main`.
  Every path below is relative to `~/dev/generic-rag-source-acl`. On the fresh worktree run `pnpm install && pnpm -r build` before any test.
- **Migration number.** One migration, `packages/db/drizzle/<NNNN>_source_acl.sql`, where `<NNNN>` is the journal tail's tag number + 1 on `origin/main` at execution time. `packages/db/src/migration-guard.test.ts` requires contiguous numbers (`tag = idx + 1`), so a branch off `origin/main` cannot skip a number. PR #23 (Plan 1) has merged, so the tail on `origin/main` today is `0034_graph_tables` (`when` `1811000000000`). By the index's build order Plan 2 takes `0035` (`when` `1812000000000`), so this migration is expected to be `0036_source_acl` with `when` `1813000000000`; take whatever is next on the base at execution time, and if the tail is at or past that `when`, use tail + `1000000000`. **Before merging,** rebase onto `origin/main`. If any branch (Plan 2, 4 or 6) landed a migration first, renumber this file, its journal `idx` and `tag`, and raise `when` above the new tail, then re-run `pnpm --filter @rag/db test -- migration-guard`.
- **No migration may use the value `'source_acl'`.** Drizzle applies every pending migration in one transaction, and Postgres refuses a new enum value inside the transaction that added it (`unsafe use of new value`). So this migration, and any later one that could run in the same `applyMigrations` call, must not mention `'source_acl'` (no partial index on it, no backfill). Runtime SQL may use it.
- **Decision record number.** D-45 is Plan 1's. Use the next free `D-<nn>` in `docs/architecture/DECISIONS.md` on `origin/main` at execution time (expected D-47 by the index's build order, after Plan 2's D-47); this plan calls it **D-47** and renumbers on rebase.
- **Test database.** Never the shared `rag` database. Once: `pnpm docker:up`, then `docker compose -f docker/docker-compose.yml exec -T postgres psql -U rag -d postgres -c "CREATE DATABASE rag_graph_plan03"`. Live tests: `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan03` (each suite creates and drops its own database from it). E2E: `E2E_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan03 E2E_SKIP_DOCKER_UP=1` (the suite migrates and truncates that database).
- **Package boundaries.** Schema and SQL only in `@rag/db`; access decisions only in `@rag/services`; routes are validate → one service call; the worker never writes SQL. `@rag/core` stays a leaf.
- **Caller principal resolution does not change.** `resolveAuthorizationScope` and `enforcedAclPrincipals` are untouched; principals stay `user:<oid>`, `group:<oid>`, `tenant:<tid>` from the `@rag/core` helpers.
- **One place for the ACL rule.** The only new read-side SQL is the `aclPredicate` branch (Task 3). Don't add source-ACL logic to `hybrid-search.ts`, `graph-visibility.ts`, `documents.ts` or anywhere else that already calls `aclPredicate` or `isDocumentReadableBy`.
- **The edge role gets nothing new.** Don't add `source_acl_entries` or the new `sources` columns to `EDGE_READ_TABLES` or `EDGE_SOURCES_COLUMNS` (`packages/db/src/entra-roles.ts`).
- **800-line hard cap per source file** (pre-commit hook). `packages/db/src/queries.ts` is grandfathered: don't edit it.
- **Tests are colocated** (`foo.ts` → `foo.test.ts`); DB-backed tests are `*.live.test.ts`, skip without `TEST_DATABASE_URL`, and create and drop their own database, as `packages/db/src/acl-enforcement.live.test.ts` does.
- **Every "can see" assertion is paired with an identity that sees nothing,** and every "sees nothing" identity is shown to see something else (a `source`-mode document in another source), so a test can't pass against a filter that hides everything (`packages/db/AGENTS.md`, "Access-control test trap").
- **A forbidden item is indistinguishable from a missing one:** the same 404, `null` or empty result for both, never a 403.
- **Log via pino, never `console.*`.** Log ids, flags, counts and reason codes only, never principals. Don't create or edit lint or formatter configs.
- **Commits:** conventional format (`feat(db):`, `test(e2e):`, `docs:`), staging files by name. No attribution lines in commit messages. No push and no PR without the owner's go-ahead.

## Review Focus

1. **A principal listed on repo B, with both A and B in scope, must read nothing of A.** The branch must match the document's own `source_id`, not any source's list. Test: Task 3, `a principal listed on source B sees nothing of source A`.
2. **A caller who picks source A (a knowledge base, a tool's `repo` argument) must get nothing from B, even though B's list names them.** Test: Task 7, `a caller who picks source A sees nothing of B, even when B's list names them`.
3. **A sync writing documents while an admin turns the mode on.** Every document must end hidden in `source_acl` mode; none may be left in `source` mode, visible to everyone the source is granted to. Test: Task 2, `documents written while the mode turns on all end in source_acl mode`.
4. **Turning the mode off on a source that is in `document` mode instead.** It must not return SharePoint's document-mode rows to `source` mode. Test: Task 2, `turning the mode off never touches an enforcing source's document-mode rows`.
5. **A refresh read the host, then an admin turned the mode off and on before it wrote.** The old reading must be dropped, not restore a list. Test: Task 2, `a refresh whose reading predates a mode change writes nothing`.
6. **A signed download link to a repo file outlives a revoked repo grant.** It must be capped the same as a per-document ACL link (300 s). Test: Task 5, `a source-ACL link is capped like a per-document one`.
7. **An admin turns the mode on in a deployment with `ACL_ENFORCEMENT` off.** Every scoped caller resolves to no principals, so the source would vanish for everyone with no error. It must be refused with 409. Test: Task 5, `enabling without a group resolver is refused with ACL_ENFORCEMENT_DISABLED, changing nothing`.

---

### Task 1: Schema and migration

**Files:**

- Create: `packages/db/drizzle/<NNNN>_source_acl.sql`, `packages/db/src/schema-source-acl.ts`
- Modify: `packages/db/drizzle/meta/_journal.json` (one entry), `packages/db/src/schema.ts` (`aclModeEnum`, three `sources` columns), `packages/db/src/index.ts` (export `schema-source-acl.js`)
- Test: `packages/db/src/source-acl-schema.live.test.ts`

**Interfaces:**

- Produces:
  - `aclModeEnum` values `["source", "document", "source_acl"]`, so `documents.aclMode` is `"source" | "document" | "source_acl"`.
  - `sources` columns `sourceAcl: boolean` (`source_acl`, not null, default false), `sourceAclRevision: number` (`source_acl_revision bigint`, mode number, not null, default 0), `sourceAclSyncedAt: Date | null` (`source_acl_synced_at timestamptz`). `getSource` and `listSources` return them without change (they `SELECT *`).
  - `sourceAclEntries` Drizzle table (exported from `@rag/db`) and `type SourceAclOrigin = "connector" | "admin"`.

Migration (exact; my calls: table, column and constraint names, one migration):

```sql
-- Per-source access lists (D-47, extends D-39). Hand-written, forward-only.
-- A source with source_acl = true serves its documents (acl_mode 'source_acl')
-- only to callers whose principals intersect its rows here. Zero rows: visible
-- to no scoped caller (fail closed). 'connector' rows are replaced by each
-- permission read; 'admin' rows are explicit grants a read never removes.
-- NO migration may use the value 'source_acl': drizzle runs pending migrations
-- in one transaction, and Postgres refuses a new enum value in the transaction
-- that added it.
ALTER TYPE acl_mode ADD VALUE 'source_acl';
--> statement-breakpoint
ALTER TABLE sources
  ADD COLUMN source_acl boolean NOT NULL DEFAULT false,
  ADD COLUMN source_acl_revision bigint NOT NULL DEFAULT 0,
  ADD COLUMN source_acl_synced_at timestamptz,
  ADD CONSTRAINT sources_one_acl_mode CHECK (
    NOT (source_acl AND COALESCE(config->'enforcePermissions' = 'true'::jsonb, false)));
--> statement-breakpoint
CREATE TABLE source_acl_entries (
  source_id  uuid NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  principal  text NOT NULL,
  origin     text NOT NULL CHECK (origin IN ('connector', 'admin')),
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_id, principal, origin));
```

The primary key's `(source_id, principal)` prefix serves the predicate's probe; no other index (my call).

- [ ] **Step 1: Write the failing live test** (own database, as `acl-enforcement.live.test.ts` creates one)

Tests: `a source cannot both enforce per-document permissions and have a source access list` (an `UPDATE sources SET source_acl = true` on a source whose config has `enforcePermissions: true` fails with `23514`), `deleting a source removes its access list`, `an unknown origin is refused` (`23514`), `a document accepts acl_mode source_acl` (an insert with `acl_mode = 'source_acl'` succeeds after `applyMigrations` returns, which also proves the migration runs in one pass on a fresh database).

- [ ] **Step 2: Run it to verify it fails**

Run: `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan03 pnpm --filter @rag/db test -- source-acl-schema`
Expected: FAIL (column `source_acl` does not exist)

- [ ] **Step 3: Write the migration, the journal entry, `schema-source-acl.ts` and the `schema.ts` changes**

`schema-source-acl.ts` mirrors `schema-document-acl.ts` (own file, header comment naming D-47 and the migration).

- [ ] **Step 4: Run it, and the migration guard, to verify they pass**

Run: `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan03 pnpm --filter @rag/db test -- source-acl-schema migration-guard`
Expected: PASS, 4 schema tests run (none skipped), guard green

- [ ] **Step 5: Commit**

```bash
git add packages/db/drizzle/<NNNN>_source_acl.sql packages/db/drizzle/meta/_journal.json packages/db/src/schema.ts packages/db/src/schema-source-acl.ts packages/db/src/index.ts packages/db/src/source-acl-schema.live.test.ts
git commit -m "feat(db): source_acl mode and source_acl_entries"
```

### Task 2: Storing and changing a source's access list

**Files:**

- Create: `packages/db/src/source-acl.ts`
- Modify: `packages/db/src/document-upsert.ts`, `packages/db/src/index.ts`
- Test: `packages/db/src/source-acl.live.test.ts`

**Interfaces:**

- Consumes: Task 1; `AclReading`, `isAclPrincipal` from `@rag/core`; `DbOrTx` from `./document-acl.js`.
- Produces (all exported from `@rag/db`):
  - `MAX_SOURCE_ACL_ENTRIES = 100_000` (connector entries per source; bounds one write) and `MAX_ADMIN_SOURCE_ACL_ENTRIES = 1_000` (my calls)
  - `type SourceAclWrite = { outcome: "written"; principals: number; unreadableReason: string | null } | { outcome: "notSourceAcl" | "sourceGone" | "stale" }`
  - `interface SourceAclEntry { principal: string; origin: SourceAclOrigin; createdBy: string | null; createdAt: Date }`
  - `setSourceAclMode(db: Db, sourceId: string, enabled: boolean): Promise<void>`
  - `replaceSourceAcl(tx: DbOrTx, sourceId: string, reading: AclReading): Promise<SourceAclWrite>`
  - `refreshSourceAcl(db: Db, sourceId: string, reading: AclReading, expectedRevision: number): Promise<SourceAclWrite>`
  - `replaceSourceAclAdminEntries(db: Db, sourceId: string, principals: readonly string[], actor: string): Promise<"written" | "notSourceAcl" | "sourceGone">`
  - `listSourceAclEntries(db: DbOrTx, sourceId: string): Promise<SourceAclEntry[]>` (ordered by origin, then principal)
  - `listSourceAclSourceIds(db: DbOrTx): Promise<string[]>` (sources with `source_acl`, ordered by id)

Behavior and locks (D-39's protocol: `upsertDocument` reads the source row `FOR KEY SHARE`, and a mode change takes it `FOR UPDATE`, so the two never interleave):

- **`setSourceAclMode`**, one transaction: `SELECT … FROM sources WHERE id = $1 FOR UPDATE`; throw `Error("setSourceAclMode: source not found")` if missing; when `enabled` and the source enforces per-document permissions, throw before writing (the CHECK would refuse it anyway). Then: set `source_acl = enabled`, `source_acl_revision + 1`, `source_acl_synced_at = NULL`; delete all of the source's `source_acl_entries` (both origins); then **on**: every document of the source gets `acl_mode = 'source_acl'`, `acl_synced_at = NULL`, `acl_revision + 1`, and its `document_acl_entries` are deleted; **off**: only documents with `acl_mode = 'source_acl'` return to `source`. Not a no-op when already on: enabling again clears the list (the service skips that case, Task 5).
- **`replaceSourceAcl`** (a savepoint when `tx` is a transaction): `SELECT source_acl FROM sources WHERE id = $1 FOR NO KEY UPDATE` (blocks a mode change and another replace, never an upsert). Missing → `sourceGone`; mode off → `notSourceAcl`, nothing written. Otherwise delete the `connector` rows, then insert the distinct principals only if the reading is `resolved`, every principal passes `isAclPrincipal`, and there are at most `MAX_SOURCE_ACL_ENTRIES`; anything else stores zero connector rows and returns its `unreadableReason` (the reading's `reason`, `"malformedPrincipal"` or `"tooManyPrincipals"`). Insert with **one** bound parameter, `INSERT … SELECT $1, p, 'connector' FROM jsonb_array_elements_text($2::jsonb) p`, because 100k rows of separate parameters pass Postgres' 65535 bind limit. Bump `source_acl_revision`; set `source_acl_synced_at` to `now()` when stored resolved, else `NULL`. `admin` rows are never touched.
- **`refreshSourceAcl`**: one transaction; the same lock and the same `sourceGone` / `notSourceAcl` answers; `stale` when `source_acl_revision ≠ expectedRevision` (a mode change or another write since the caller read the source); otherwise `replaceSourceAcl(tx, …)`.
- **`replaceSourceAclAdminEntries`**: stores nothing partial: throws `RangeError` before any write if any principal fails `isAclPrincipal` or there are more than `MAX_ADMIN_SOURCE_ACL_ENTRIES`. Same lock and answers; replaces the `admin` rows wholesale with `created_by = actor`. Doesn't bump the revision (a connector reading in flight stays valid).
- **`upsertDocument`**: its source read becomes `SELECT COALESCE(config->'enforcePermissions' = 'true'::jsonb, false) AS enforced, source_acl FROM sources WHERE id = … FOR KEY SHARE`, and a new row's `acl_mode` is `document` when enforced, `source_acl` when `source_acl`, else `source`. `row.acl` is still applied only when enforced. The `ON CONFLICT` set list stays without `acl_mode`.

- [ ] **Step 1: Write the failing live tests**

Tests:

- `turning the mode on moves every document of the source to source_acl mode and clears its list`
- `turning the mode off returns them to source mode and deletes both origins' entries`
- `turning the mode off never touches an enforcing source's document-mode rows` (a source with `setSourcePermissionEnforcement(true)` and a document with entries; `setSourceAclMode(false)` leaves that row in `document` mode with its entries)
- `a source that enforces per-document permissions cannot turn the mode on` (throws; nothing changed)
- `a new document of a source_acl source is inserted in source_acl mode, and its acl reading is ignored`
- `documents written while the mode turns on all end in source_acl mode` (50 `upsertDocument` calls and one `setSourceAclMode(true)` under `Promise.all`; afterwards zero documents of the source have `acl_mode = 'source'`)
- `replace writes distinct connector entries and stamps synced_at` (`{ outcome: "written", principals: 2, unreadableReason: null }` for a reading with a duplicate)
- `an unreadable reading, a malformed principal or too many principals clears connector entries and keeps admin entries` (three cases; each returns its `unreadableReason`, leaves the admin row, nulls `source_acl_synced_at`)
- `replace on a source not in the mode writes nothing, and on a missing source says sourceGone`
- `a refresh whose reading predates a mode change writes nothing` (read `sourceAclRevision` with `getSource`; toggle off then on; `refreshSourceAcl` with the old revision returns `stale`; zero entries)
- `admin entries are replaced wholesale and survive connector replaces`
- `admin entries refuse a malformed principal without writing anything`
- `listSourceAclSourceIds lists only sources in the mode`

- [ ] **Step 2: Run them to verify they fail**

Run: `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan03 pnpm --filter @rag/db test -- source-acl.live`
Expected: FAIL (module `./source-acl.js` not found)

- [ ] **Step 3: Implement `source-acl.ts` and the `upsertDocument` change**; export from `index.ts`

- [ ] **Step 4: Run them, and the D-39 suites, to verify they pass**

Run: `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan03 pnpm --filter @rag/db test -- source-acl.live document-acl acl-enforcement`
Expected: PASS, 13 new tests run; the D-39 suites unchanged

- [ ] **Step 5: Commit**

```bash
git add packages/db/src/source-acl.ts packages/db/src/source-acl.live.test.ts packages/db/src/document-upsert.ts packages/db/src/index.ts
git commit -m "feat(db): store, replace and refresh a source's access list"
```

### Task 3: Enforcing it in `aclPredicate` (the leak tests)

**Files:**

- Modify: `packages/db/src/acl-enforcement.ts`, `packages/db/src/acl-enforcement.test.ts`, `packages/db/src/acl-predicate.explain.live.test.ts`
- Test: `packages/db/src/source-acl-enforcement.live.test.ts`

**Interfaces:**

- Consumes: Tasks 1–2; `hybridSearch`, `isDocumentReadableBy`, `upsertDocument`, `replaceDocumentAcl`, `createSource`, `createLabel`, `appendPolicyVersion` from `@rag/db`.
- Produces: `aclPredicate(principals)` keeps its signature. `null` and `[]` emit exactly what they emit today (so `[]`, a static or shared token, admits no `source_acl` row). A listed set emits:

```sql
AND (
  doc.acl_mode = 'source'
  OR (doc.acl_mode = 'document' AND EXISTS (
        SELECT 1 FROM document_acl_entries e
        WHERE e.document_id = doc.id
          AND e.principal IN (SELECT jsonb_array_elements_text($1::jsonb))))
  OR (doc.acl_mode = 'source_acl' AND EXISTS (
        SELECT 1 FROM source_acl_entries s
        WHERE s.source_id = doc.source_id
          AND s.principal IN (SELECT jsonb_array_elements_text($2::jsonb))))
)
```

`$1` and `$2` are the same JSON array (drizzle binds each use separately): two parameters however many principals, six across hybrid search's three uses. The `doc.acl_mode = 'document'` guard is new and keeps a stray `document_acl_entries` row from admitting a `source_acl` document. Update the function comment.

- [ ] **Step 1: Write the failing tests**

Unit (`acl-enforcement.test.ts`): rename `binds one parameter however many principals` to `binds one parameter per ACL branch however many principals` (70,000 principals give exactly 2 parameters, each the full array); add `principals [] admits no source_acl row` (text contains `doc.acl_mode = 'source'`, not `source_acl_entries`) and `listed principals check the document's own source's list` (text contains `s.source_id = doc.source_id`).

Live (`source-acl-enforcement.live.test.ts`). Seed as `acl-enforcement.live.test.ts` does (an allowed label, real `hybridSearch` with dense and sparse arms). Sources: A and B in `source_acl` mode, C in `source` mode; documents in each sharing one query term. Each test asserts through **both** `hybridSearch` (document ids returned) and `isDocumentReadableBy`:

- `a principal on the source's list reads its documents; one not on it reads nothing of them` (the second still reads C)
- `a group or tenant principal on the list admits exactly the callers holding it`
- `a principal listed on source B sees nothing of source A` (scope {A, B, C}; listed only on B; gets B and C, nothing of A)
- `a static token (principals []) reads no source_acl document but still reads source-mode ones`
- `a source_acl source with zero entries is visible to admin only`
- `a stray document_acl_entries row never admits a source_acl document` (insert the row directly)
- `a revoked entry stops admitting on the next read` (`replaceSourceAcl` without it)
- `an admin entry admits after the connector entries are cleared by an unreadable read`
- `dense and sparse pools are filtered before LIMIT` (as in `acl-enforcement.live.test.ts`: hidden `source_acl` chunks rank first for the admin and never cost a listed caller a `topK` slot)

Explain (`acl-predicate.explain.live.test.ts`): add `probes source_acl_entries through an index for 1,000 principals`. Seed 200 `source_acl` sources × 100 documents and 500 entries per source, `ANALYZE`, and assert every plan node on `source_acl_entries` is an index node, never `Seq Scan`, as the existing case does for `document_acl_entries`.

- [ ] **Step 2: Run them to verify they fail**

Run: `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan03 pnpm --filter @rag/db test -- acl-enforcement source-acl-enforcement acl-predicate`
Expected: FAIL (the new cases: `source_acl` documents are invisible to every scoped caller, and the parameter count is 1)

- [ ] **Step 3: Change `aclPredicate`**

- [ ] **Step 4: Run them to verify they pass**

Run: same as Step 2
Expected: PASS, every live test runs. A failure in the live suite is a bug in `aclPredicate` or Task 2: fix it there, never in the test.

- [ ] **Step 5: Commit**

```bash
git add packages/db/src/acl-enforcement.ts packages/db/src/acl-enforcement.test.ts packages/db/src/acl-predicate.explain.live.test.ts packages/db/src/source-acl-enforcement.live.test.ts
git commit -m "feat(db): aclPredicate admits source_acl documents by their source's list"
```

### Task 4: `Connector.readSourceAcl` and the per-source refresh

**Files:**

- Create: `apps/worker/src/handlers/refresh-source-acl.ts`
- Modify: `packages/core/src/interfaces.ts` (the `Connector` interface), `apps/worker/src/handlers/refresh-acls.ts`, `apps/worker/src/handlers/refresh-acls.test.ts` (its `vi.mock("@rag/db")` gains `listSourceAclSourceIds` and `refreshSourceAcl`)
- Test: `apps/worker/src/handlers/refresh-source-acl.test.ts`

**Interfaces:**

- Consumes: Task 2 (`refreshSourceAcl`, `listSourceAclSourceIds`, `SourceAclWrite`); `getSource` (whose row now carries `sourceAcl` and `sourceAclRevision`); `enqueueAclRefresh` from `@rag/ingestion`.
- Produces:
  - On `Connector` (`@rag/core`): `readSourceAcl?(): Promise<AclReading>`. Doc comment: reads the access list of the **whole** source, once per refresh, for a source in `source_acl` mode; permissions only, never content; must return `unreadable` on any failure and never an empty `resolved` list it did not actually read.
  - `refreshWholeSourceAcl(source: NonNullable<Awaited<ReturnType<typeof getSource>>>, deps: WorkerDeps): Promise<SourceAclWrite>` (the same source type `buildReader` takes)

Behavior:

- `refreshWholeSourceAcl` uses `source.sourceAclRevision` as `expectedRevision`. It was read before the host call, which is what makes a later mode change come back `stale`. It builds the connector with `deps.makeConnector` exactly as `buildReader` in `refresh-acls.ts` does: a build failure is `unreadable("connectorUnavailable")`, with the same `acl.refresh.connector_unavailable` warning; no `readSourceAcl` is `unreadable("aclNotSupported")`; a throw is `unreadable("readFailed")`. Then it calls `refreshSourceAcl(deps.db, source.id, reading, expectedRevision)`.
- `handleRefreshAcls`: after `getSource`, a source with `sourceAcl === true` takes this path instead of the document pages; the existing `notEnforcing` check (`refresh-acls.ts:138`) applies only to the other path. The summary keeps today's keys and adds `mode: "source_acl"` and `principals`: `outcome` is `completed` (written or stale) or `enforcementTurnedOff` (`notSourceAcl`); `resolved` and `unreadable` are 1 or 0; `unreadableReasons` counts the stored reason code (bucketed through `REASON_CODE` as today); `stale` is 1 or 0; `pages` and `documents` are 0. Document-path summaries don't change shape.
- `handleRefreshAclsSchedule` enqueues one refresh per id in `listPermissionEnforcingSourceIds` and `listSourceAclSourceIds` (disjoint by the Task 1 CHECK); `sources` in its log line counts both.

- [ ] **Step 1: Write the failing tests** (`refresh-source-acl.test.ts`, with the mocking style of `refresh-acls.test.ts`)

- `reads the whole source once and writes it with the revision read before the call`
- `a read that throws, a connector that cannot be built, or one without readSourceAcl writes unreadable` (three cases, reason codes `readFailed`, `connectorUnavailable`, `aclNotSupported`)
- `a stale write is counted, not retried` (`stale: 1`, `outcome: "completed"`, no second read)
- `a source whose mode went off before the write ends with enforcementTurnedOff`
- `logs one acl.refresh.summary with mode source_acl, the principal count and reason codes only` (the logged JSON contains no principal)
- `a source in neither mode is notEnforcing and reads nothing`

In `refresh-acls.test.ts`, add `enqueues one refresh per enforcing or source_acl source`, and default the new mocks so every existing test passes unchanged.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/core build && pnpm --filter @rag/worker test -- refresh-`
Expected: FAIL (module `./refresh-source-acl.js` not found)

- [ ] **Step 3: Add `readSourceAcl` to `Connector`; implement `refreshWholeSourceAcl` and the two handler changes**

- [ ] **Step 4: Run them to verify they pass**

Run: `pnpm -r build && pnpm --filter @rag/worker test -- refresh-`
Expected: PASS, the 7 new tests and every existing `refresh-acls` test

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/interfaces.ts apps/worker/src/handlers/refresh-source-acl.ts apps/worker/src/handlers/refresh-source-acl.test.ts apps/worker/src/handlers/refresh-acls.ts apps/worker/src/handlers/refresh-acls.test.ts
git commit -m "feat(worker): refresh a source_acl source with one readSourceAcl per run"
```

### Task 5: Services

**Files:**

- Create: `packages/services/src/source-acl.ts`
- Modify: `packages/services/src/errors.ts`, `packages/services/src/index.ts`, `packages/services/src/sources.ts` (`createSource`, `setPermissionEnforcement`), `packages/services/src/documents.ts` (link ceiling, `:204`)
- Test: `packages/services/src/source-acl.test.ts`; add cases to `sources.enforcement.test.ts`, `sources.test.ts`, `documents.download.test.ts`

**Interfaces:**

- Consumes: Task 2; `enqueueAclRefresh` from `@rag/ingestion`; `isAclPrincipal`, `ValidationError`, `NotFoundError`, `RagError` from `@rag/core`.
- Produces (exported from `@rag/services`):
  - `class SourceAclForbiddenError extends RagError` (code `FORBIDDEN`, fixed text "changing a source access list requires an admin principal")
  - `class SourceAclUnavailableError extends RagError` (code `ACL_ENFORCEMENT_DISABLED`, fixed text naming the reason: with `ACL_ENFORCEMENT` off no caller has principals, so the source would be hidden from every user)
  - `interface SetSourceAclInput { sourceId: string; enabled: boolean; actor: string }`
  - `interface SetSourceAclResult { sourceId: string; sourceAcl: boolean; refreshJobId: string | null }`
  - `setSourceAcl(deps: ServiceDeps, scope: AuthorizationScope, input: SetSourceAclInput): Promise<SetSourceAclResult>`
  - `interface SourceAclView { sourceId: string; sourceAcl: boolean; revision: number; syncedAt: string | null; entries: { principal: string; origin: "connector" | "admin"; createdBy: string | null; createdAt: string }[] }`
  - `getSourceAcl(deps: ServiceDeps, scope: AuthorizationScope, sourceId: string): Promise<SourceAclView>`
  - `replaceSourceAclAdminEntries(deps: ServiceDeps, scope: AuthorizationScope, input: { sourceId: string; principals: string[]; actor: string }): Promise<SourceAclView>`
  - `CreateSourceInput` gains `sourceAcl?: boolean`.

Behavior (order matters; each refusal happens before any write):

- All three functions refuse a non-admin scope (`scope.enforcedSourceIds !== null`) with `SourceAclForbiddenError` before any DB read. A missing source is `NotFoundError` (the existing `sourceNotFound`).
- `setSourceAcl`, enabling: no `deps.groupResolver` → `SourceAclUnavailableError`; the source enforces per-document permissions → `ValidationError("a source with per-document permission enforcement cannot also have a source access list; turn enforcement off first")`. Calls `setSourceAclMode` unless the source is already on. Only after that commits, `refreshJobId = await enqueueAclRefresh(deps.queue, { sourceId })` (null when one is already queued). An enqueue failure propagates; the documents stay hidden (fail closed). Disabling needs no resolver, calls `setSourceAclMode(…, false)` and enqueues nothing. Logs `marker: "source.source_acl_set"` with `sourceId`, `sourceAcl`, `actor`.
- `replaceSourceAclAdminEntries`: lower-cases each principal, then any that fails `isAclPrincipal` is `ValidationError` naming its index (not its value). More than `MAX_ADMIN_SOURCE_ACL_ENTRIES` is a `ValidationError`, and so is a source not in the mode ("enable the source access list first"). Returns the fresh view and logs `marker: "source.source_acl_admin_entries_set"` with the count, never the principals.
- `createSource` with `sourceAcl: true`: no resolver → `SourceAclUnavailableError`; inserts with `sourceAcl: true` in the same insert, so no document of the source is ever in `source` mode, then enqueues the refresh. Plan 6 creates git sources this way.
- `setPermissionEnforcement`, enabling on a source with `sourceAcl` → `ValidationError("a source with a source access list cannot also enforce per-document permissions; turn the source access list off first")` before any write.
- `getDocumentDownloadLink`: the ceiling applies when `row.aclMode !== "source"`.

- [ ] **Step 1: Write the failing tests**

`source-acl.test.ts`, mirroring `sources.enforcement.test.ts`:

- `a non-admin is refused before any DB read`
- `enabling without a group resolver is refused with ACL_ENFORCEMENT_DISABLED, changing nothing`
- `enabling on a source that enforces per-document permissions is a ValidationError, changing nothing`
- `enabling turns the mode on, then enqueues one ACL refresh` (the enqueue happens after `setSourceAclMode` resolves)
- `enabling an already-on source changes nothing but enqueues the refresh again`
- `disabling works without a group resolver and enqueues nothing`
- `an unknown source is NotFoundError`
- `admin entries are lower-cased, and a malformed principal, more than 1000, or a source not in the mode is refused`
- `getSourceAcl returns the mode, revision, synced time and entries`
- `logs ids, the flag, counts and the actor only`

Also: `sources.enforcement.test.ts` adds `enabling enforcement on a source with a source access list is a ValidationError`. `sources.test.ts` adds `creating a source with sourceAcl inserts it in the mode and enqueues a refresh` and `creating a source with sourceAcl without a group resolver is refused`. In `documents.download.test.ts`, the `it.each` table gains the row `["a source-ACL link is capped like a per-document one", "source_acl", 3600, undefined, 300]`.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/services test -- source-acl sources documents.download`
Expected: FAIL (module `./source-acl.js` not found; the new download row signs for 3600)

- [ ] **Step 3: Implement the service, the errors and the three edits**

- [ ] **Step 4: Run them to verify they pass**

Run: `pnpm -r build && pnpm --filter @rag/services test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/services/src/source-acl.ts packages/services/src/source-acl.test.ts packages/services/src/errors.ts packages/services/src/index.ts packages/services/src/sources.ts packages/services/src/sources.enforcement.test.ts packages/services/src/sources.test.ts packages/services/src/documents.ts packages/services/src/documents.download.test.ts
git commit -m "feat(services): admin service for source access lists"
```

### Task 6: API routes

**Files:**

- Modify: `apps/api/src/routes/sources.ts`
- Test: `apps/api/src/routes/source-acl.test.ts`

**Interfaces:**

- Consumes: Task 5.
- Produces:
  - `POST /sources/:id/source-acl`, body `z.object({ enabled: z.boolean() }).strict()`, rate limit 6/min → `SetSourceAclResult`, **202** when enabling, **200** when disabling
  - `GET /sources/:id/source-acl` → `SourceAclView` (200)
  - `PUT /sources/:id/source-acl/admin-entries`, body `z.object({ principals: z.array(z.string().max(80)).max(1000) }).strict()`, rate limit 6/min → `SourceAclView` (200)
  - `POST /sources` body gains `sourceAcl: z.boolean().optional()`

`FORBIDDEN` (403), `NOT_FOUND` (404), `VALIDATION_ERROR` (400) and `ACL_ENFORCEMENT_DISABLED` (409) are already in `STATUS_BY_CODE`; no error-handler change.

- [ ] **Step 1: Write the failing tests** (in-process `buildServer`, faking only `@rag/db` and `@rag/ingestion`, as `source-permission-enforcement.test.ts` does)

- `an admin enabling it gets 202 with the refresh job id`
- `a scoped token gets 403 on all three routes, and nothing is written`
- `disabling is 200 and enqueues nothing`
- `enabling without a group resolver is 409 with the reason`
- `GET returns the view; an unknown id is 404`
- `PUT validates the body (strict, at most 1000) and returns the view`
- `a non-uuid id is 400`
- `POST /sources passes sourceAcl through`

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/api test -- source-acl`
Expected: FAIL (404 on the new routes)

- [ ] **Step 3: Add the routes** (validate → one service call)

- [ ] **Step 4: Run them to verify they pass**

Run: `pnpm --filter @rag/api test`
Expected: PASS, including `source-permission-enforcement` and `error-handler`

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/routes/sources.ts apps/api/src/routes/source-acl.test.ts
git commit -m "feat(api): source access list admin routes"
```

### Task 7: End-to-end leak suite across every read path

**Files:**

- Create: `tests/e2e/src/fakes/fake-source-acl-host.ts`
- Test: `tests/e2e/src/specs/source-acl.spec.ts`

**Interfaces:**

- Consumes: Tasks 1–6; `buildTestApi`, `buildTestMcp`, `runOneIngestion`, `createCustomSource`, `openTestDb`, `truncateAll` (helpers); `createQueue`, `JOB_NAMES` from `@rag/ingestion`; `handleRefreshAcls`, `WorkerDeps` from `@rag/worker`; `FakeConnector`, `plainTextDoc`, `FakeGenerator`, `FakeObjectStore` from `@rag/test-fixtures`; `signInternalScopeToken` from `@rag/core`.
- Produces: `createFakeSourceAclHost(): { set(sourceId: string, reading: AclReading | "throw"): void; connector(sourceId: string): Connector; reads(sourceId: string): number }`. The connector's `readSourceAcl` returns the current reading (default `unreadable("unset")`) or throws; `list` and `fetch` throw (the refresh must never fetch content).

Setup follows `permission-enforcement.spec.ts` (real pg-boss in its own schema, dropped afterwards) and `document-acl.spec.ts` (the `observe` helper over every read path, the `refreshAcls` helper calling `handleRefreshAcls` with `makeConnector: (s) => host.connector(s.id)`). Three `custom` sources: A and B (put in the mode through `POST /sources/:id/source-acl`), C (`source` mode), each ingested with `FakeConnector` documents that share one query term. A static `GroupResolver` (as in `permission-enforcement.spec.ts`) gives: alice (user principal), bob (member of group G), carol, dave (tenant member only), and an outsider (not a tenant member). Every caller's scope token allows {A, B, C}. The static admin token is the admin.

Read paths observed for each caller: `POST /search`, `POST /ask` (generator context and citations), `GET /documents/:id`, `GET /documents/:id/download`, MCP `get_document`, and MCP `search_documents` (document ids from `structuredContent.results`, the same result objects `/search` returns).

- [ ] **Step 1: Write the tests** (each asserts the exact readable set for every identity on every path, and that each "sees nothing of A or B" identity still reads C)

- `enabling the mode enqueues a refresh and hides A and B from every scoped caller until it runs` (202; the `JOB_NAMES.refreshAcls` job exists in pg-boss; admin still reads all)
- `after a refresh, each caller reads exactly the sources whose lists name them` (A: `user:alice`, `group:G`; B: `user:carol`)
- `a caller who picks source A sees nothing of B, even when B's list names them` (carol, `/search` and `/ask` with `sourceIds: [A]`, MCP `search_documents` with `sourceIds: [A]`: nothing)
- `a static scoped token and a shared (Teams) token read no source_acl document, but still read C`
- `an admin entry survives the next connector refresh` (PUT `user:<outsider>` on B; refresh B; outsider reads B)
- `a revoked grant stops being served after the next refresh` (A refreshed without `group:G`: bob loses A on every path)
- `a failed host read hides the source from everyone scoped` (A set to `"throw"`; alice loses A; the refresh never called `list` or `fetch`)
- `a tenant entry admits tenant members and not the outsider` (A refreshed with `tenant:<tid>`)
- `turning the mode off returns A to everyone in scope` (200)

- [ ] **Step 2: Run them**

Run: `pnpm -r build && E2E_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan03 E2E_SKIP_DOCKER_UP=1 pnpm --filter @rag/e2e test -- source-acl document-acl permission-enforcement`
Expected: PASS, 9 new tests, and the D-39 suites unchanged. A failure is a bug in Tasks 2–6: fix it there, never in the test.

- [ ] **Step 3: Commit**

```bash
git add tests/e2e/src/fakes/fake-source-acl-host.ts tests/e2e/src/specs/source-acl.spec.ts
git commit -m "test(e2e): source access list leak suite across every read path"
```

### Task 8: Graph reads

Plan 1's graph reads apply `aclPredicate` through `servableDocumentFilter` (`packages/db/src/graph-visibility.ts`, on `origin/main` since PR #23 merged), so they inherit Task 3 with no code change. This task proves it.

**When:** on this branch. PR #23 has merged, so a worktree based on `origin/main` already has `packages/db/src/graph-visibility.ts`.

**Files:**

- Test: `packages/db/src/graph-leak-source-acl.live.test.ts`

**Interfaces:**

- Consumes: Plan 1's `createGraphTestDb` (`./graph-test-db.js`), `replaceDocumentGraphRows`, `resolveGraphVisibility(db, scope, neverAllowLabels, requestedSourceIds?)`, `findVisibleGraphNode`, `visibleGraphNeighborhood`; Task 2's `setSourceAclMode`, `replaceSourceAcl`.

Each case asserts with `findVisibleGraphNode` **and** `visibleGraphNeighborhood`, pairs the forbidden caller with one who sees the item, and "hidden" means exactly the empty result a missing node gives.

- [ ] **Step 1: Write the tests**
  - `a node only a source_acl document supports is hidden from a principal not on the list, and shown to one on it`
  - `a principal on B's list gets nothing that only A supports` (node, edge, citation, node key)
  - `a shared node shows each caller only the citations from sources whose lists name them`
  - `principals [] gets nothing from a source_acl source's graph`
  - `a revoked entry hides the graph on the next read`

- [ ] **Step 2: Run them**

Run: `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan03 pnpm --filter @rag/db test -- graph-leak`
Expected: PASS, 5 new tests and Plan 1's leak suite. A failure means a graph read bypasses `aclPredicate`: fix it in `graph-visibility.ts`, never in the test.

- [ ] **Step 3: Commit**

```bash
git add packages/db/src/graph-leak-source-acl.live.test.ts
git commit -m "test(db): graph leak test for source access lists"
```

### Task 9: Decision record and docs

**Files:**

- Modify: `docs/architecture/DECISIONS.md` (index row, a `### D-47` section, a pointer line in D-39), `docs/architecture/ARCHITECTURE.md` ("Per-document access lists (D-39)" and "Not a general permission system"), `docs/reference/API.md` (endpoint summary, rate limits, error codes, three endpoint sections, `sourceAcl` on `POST /sources`), `packages/db/AGENTS.md` (a trip-wire), `apps/worker/AGENTS.md` (the ACL refresh bullet)

- [ ] **Step 1: Write D-47, "Per-source access lists (`source_acl` mode), extending D-39"**

Use the existing record format (Date 2026-12-28, Decision, Why, Rejected, Consequences, Status `active`, Source: the spec path in `~/dev/graphrag` and `packages/db/src/source-acl.ts`). Content:

- Decision: the third mode, the two origins, fail closed (zero connector entries on any failed or malformed read; zero entries match no scoped caller), mutual exclusion with `enforcePermissions` (CHECK), one predicate branch keyed by the document's own source, the per-source refresh path and `Connector.readSourceAcl`.
- Why: per-document lists for code would mean about 300k files × hundreds of readers and one host call per file per refresh (spec §6 item 4).
- Rejected: per-document lists for repos (that cost); a predicate that joins `sources` per row instead of mirroring the mode onto documents (an extra lookup inside every candidate CTE); storing host-local groups (expanded, as D-39 does for site groups).
- Consequences: a revoked repo grant stops being served after the next `rag.refresh_acls` run; static and shared tokens read no `source_acl` document; source names still follow the admin grant; enabling needs `ACL_ENFORCEMENT`.

In D-39, add one line pointing to D-47. ARCHITECTURE.md: "Two modes" becomes three, and the last bullet of "What this system is not" names both kinds of list.

`packages/db/AGENTS.md`, under "Things that will trip you up": `acl_mode 'source_acl'` was added with `ALTER TYPE … ADD VALUE`, so no migration may use it (drizzle runs pending migrations in one transaction).

- [ ] **Step 2: Check the docs**

Run: `pnpm format:check`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add docs/architecture/DECISIONS.md docs/architecture/ARCHITECTURE.md docs/reference/API.md packages/db/AGENTS.md apps/worker/AGENTS.md
git commit -m "docs: D-47 per-source access lists extend D-39"
```

---

## Interfaces Plan 6 builds on

A connector never writes the list; it reads it. The worker and the services write.

- **Read (the connector's one job):** implement `readSourceAcl(): Promise<AclReading>` on the git connector (Task 4). It returns `{ kind: "resolved", principals }` built only with `userPrincipal`, `groupPrincipal` and `tenantPrincipal` from `@rag/core`, or `{ kind: "unreadable", reason }` on any failure, an unmappable user it can't leave out safely, or an Azure DevOps deny it can't resolve. It never throws.
- **Set (a new repo source):** `createSource(deps, ADMIN_SCOPE, { kind, name, config, sourceAcl: true })` (`@rag/services`, Task 5; `POST /sources` with `"sourceAcl": true`, Task 6). This inserts the source in the mode, so its documents are never in `source` mode, and enqueues the first read. For an existing source: `setSourceAcl(deps, scope, { sourceId, enabled: true, actor })` / `POST /sources/:id/source-acl`. Both write through `setSourceAclMode(db: Db, sourceId: string, enabled: boolean): Promise<void>` (Task 2).
- **Replace (every write of a reading):** `replaceSourceAcl(tx: DbOrTx, sourceId: string, reading: AclReading): Promise<SourceAclWrite>` (Task 2). Only `connector` entries are replaced, and anything short of a fully valid `resolved` reading stores zero of them. A sync that reads permissions itself calls `refreshSourceAcl` below with the revision it read first, never `replaceSourceAcl` directly.
- **Refresh (scheduled or on demand):** `enqueueAclRefresh(queue, { sourceId })` (`@rag/ingestion`, existing) runs `rag.refresh_acls`, which calls `refreshWholeSourceAcl(source, deps)` (Task 4). That reads `source.sourceAclRevision`, calls `readSourceAcl()` once, and writes through `refreshSourceAcl(db: Db, sourceId: string, reading: AclReading, expectedRevision: number): Promise<SourceAclWrite>` (Task 2). The `rag.refresh_acls_schedule` tick covers every source in the mode (`listSourceAclSourceIds`).
- **Explicit grants (a headless agent's app):** `replaceSourceAclAdminEntries(deps, scope, { sourceId, principals, actor })` / `PUT /sources/:id/source-acl/admin-entries`. These entries survive every connector replace.

## Done when

- `~/dev/generic-rag-source-acl` on `feat/source-acl`: `pnpm -r build && TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan03 pnpm -r --filter '!@rag/e2e' run test` passes, and the source-ACL live suites run rather than skip. Plus `pnpm typecheck`, `pnpm lint` and `pnpm format:check`.
- `E2E_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan03 E2E_SKIP_DOCKER_UP=1 pnpm e2e` passes, including `source-acl`, `document-acl` and `permission-enforcement`.
- Task 8 has run here.
- The migration number and `when` are checked against `origin/main` again immediately before merging.
- No source is in the mode unless an admin puts it there, so generic-rag's existing behavior is unchanged. No branch is pushed and no PR is opened without the owner's go-ahead.
