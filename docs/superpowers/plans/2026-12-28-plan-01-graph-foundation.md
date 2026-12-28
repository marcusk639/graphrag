# Plan 1: Graph foundation — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A graph engine package with a stable model and store interface, and generic-rag tables, writes, cleanup and permission-filtered reads for it, proven by a leak test and a volume test.

**Architecture:** `@graphrag/engine` (TypeScript, in `~/dev/graphrag`) holds pure types, node-key helpers, fragment validation and a generic `GraphStore<TVisibility>` interface. It knows nothing about databases, labels or ACLs. generic-rag stores the graph in four new Postgres tables owned by `@rag/db`, and every read joins evidence to `documents doc` and applies generic-rag's four existing permission filters unchanged. A new `@rag/graph` package adapts the `@rag/db` functions to the engine interface, with `AuthorizationScope` as the visibility handle.

**Not in this plan:** `graph_descriptions`, `graph_summaries` and `graph_summary_documents` (spec §7) arrive with the prose builder in Plan 10. Jobs, the off switch and graph context in `ask` arrive in Plan 2, and the `source_acl` branch of the ACL filter in Plan 3. Graph reads inherit Plan 3's branch automatically because they call `aclPredicate`.

**Tech Stack:** TypeScript 5.9.3, Node ≥22.12, pnpm 9.12.0, Vitest 4.1.12, Drizzle ORM 0.45 with hand-written SQL migrations, Postgres 16 (`pgvector/pgvector:pg16` locally).

**Spec:** `docs/superpowers/specs/2026-12-28-graphrag-design.md` (§6 items 2–3, §7, §10, §13 leak and volume tests, §14 step 1). Plan index: `docs/superpowers/plans/2026-12-28-graphrag-plan-index.md`.

## Global Constraints

- **Baseline:** generic-rag `origin/main`. Another session holds the generic-rag checkout, so all generic-rag work happens in a new worktree: `git -C ~/dev/generic-rag worktree add ../generic-rag-graph -b feat/graph-foundation origin/main`. Every generic-rag path below is relative to `~/dev/generic-rag-graph`.
- **Database access only through `@rag/db`.** Schema and SQL live there. `@rag/db` must not import `@graphrag/engine`.
- **The engine has no database driver, HTTP layer, label or ACL knowledge.** It has no runtime dependencies.
- **Forward-only, hand-written migrations.** Add `packages/db/drizzle/0034_graph_tables.sql` and one journal entry. Before adding it, check the journal tail against `origin/main` (the last entry today is idx 32, `0033_audit_log_source_prompt_ids`, `when` 1810000000000). The new `when` must be strictly greater; use 1811000000000 unless another branch has taken it.
- **800-line hard cap per source file** (pre-commit hook). Aim for 200–400.
- **Tests are colocated** (`foo.ts` → `foo.test.ts`). DB-backed tests are `*.live.test.ts`, skip without `TEST_DATABASE_URL`, and create and drop their own database, as `packages/db/src/acl-enforcement.live.test.ts` does.
- **Local test database:** `pnpm docker:up`, then `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag`. On a fresh worktree run `pnpm install && pnpm -r build` before tests.
- **Every "can see" assertion is paired with an identity that sees nothing** (repo convention, `packages/db/AGENTS.md`).
- **A forbidden item is indistinguishable from a missing one:** reads return `null` or an empty result, never an error, for both.
- **Log via pino, never `console.*`.** Don't create or edit lint or formatter configs (a hook blocks them); use defaults.
- **Commits:** conventional format (`feat:`, `test:`, `docs:`), staging files by name. End every commit message with `Claude-Session: https://claude.ai/code/session_011RPBdyQLDSRAEtBrECzTd9`.

## Review Focus

1. **Two documents sharing a node are written at the same time** (two repos depending on `package:npm:react`). Both writes must succeed without a deadlock. Test: Task 5, `concurrent writes sharing nodes both commit`.
2. **Orphan cleanup runs while a write is reusing a node it is about to delete.** The write must still commit with all its evidence (retrying if cleanup got there first). Test: Task 6, `cleanup never deletes a node a concurrent write is attaching to`.
6. **Many documents in one repo write into the same hub node at once** (the `repo:` node during a backfill). Writes must not wait on each other. Test: Task 5, `writes into an existing shared node don't wait for each other`.
7. **A caller has access to sources A and B but picked only A** (a tool's `repo` argument, or a knowledge base picked in the web app). Nothing from B may appear. Test: Task 8, `a caller who picks source A gets nothing from source B`.
3. **A document is re-extracted and its new graph drops an edge.** The edge must disappear from reads at once, before cleanup runs. Test: Task 7, `an edge whose only evidence was replaced is hidden before cleanup`.
4. **The graph has cycles** (A calls B calls A). Traversal must terminate without duplicate nodes or edges. Test: Task 7, `cycles terminate without duplicates`.
5. **A hub node has thousands of neighbors.** The result must stop at the limit and say it was truncated. Test: Task 7, `hub neighborhoods truncate at the limit`.

---

## Part A: the engine (`~/dev/graphrag`)

### Task 1: Engine package, model and node keys

**Files:**

- Create: `package.json`, `tsconfig.json`, `.gitignore`, `src/model.ts`, `src/keys.ts`, `src/version.ts`, `src/index.ts`
- Test: `src/keys.test.ts`
- Modify: `CLAUDE.md` (replace "Current state" and "Related project" sections)

**Interfaces:**

- Produces:
  - `NODE_KINDS` (readonly tuple) and `type NodeKind`: `"repo" | "file" | "symbol" | "package" | "service" | "host" | "route" | "queue" | "table" | "cfr_section" | "term" | "person" | "folder" | "thread" | "document"`
  - `EDGE_KINDS` and `type EdgeKind`: `"contains" | "defines" | "imports" | "references" | "calls" | "depends_on" | "publishes" | "exposes" | "owns" | "calls_route" | "publishes_to" | "consumes" | "reads" | "writes" | "cites" | "defines_term" | "uses_term" | "authored" | "reply_to" | "links_to"`
  - `type Confidence = "exact" | "pattern" | "resolved" | "ambiguous" | "unresolved"`
  - `interface NodeRef { kind: NodeKind; key: string }`
  - `interface EdgeRef { kind: EdgeKind; src: NodeRef; dst: NodeRef }`
  - `interface EvidenceLocation { lineStart?: number; lineEnd?: number; section?: string; chunkOrdinal?: number }`
  - Key builders, each returning the full key string with its kind prefix: `repoKey(slug: string)` → `repo:<slug>`; `fileKey(repo: string, path: string)` → `file:<repo>:<path>`; `symbolKey(repo: string, path: string, qualifiedName: string)` → `symbol:<repo>:<path>#<qualifiedName>`; `packageKey(ecosystem: string, name: string)` → `package:<ecosystem>:<name>`; `serviceKey(name: string)` → `service:<name>`; `hostKey(host: string)` → `host:<lower-cased host>`; `routeKey(host: string, method: string, path: string)` → `route:<lower-cased host>:<UPPER method> <path>`; `queueKey(name: string)` → `queue:<name>`; `tableKey(name: string)` → `table:<name>`; `cfrKey(title: number, section: string)` → `cfr:<title>:<section>`; `personKey(email: string)` → `person:<lower-cased email>`
  - `isKeyOfKind(kind: NodeKind, key: string): boolean`
  - `displayName(ref: NodeRef): string`: the key with its `<prefix>:` removed. Display names are only ever derived from the key, so a name can never reveal more than the key does (spec §7).
  - `ENGINE_VERSION = "0.1.0"`

Prefixes: every kind's prefix is its kind name, except `cfr_section` → `cfr`. Keys are at most 2048 characters, non-empty after the prefix, and contain no control characters (my call).

- [ ] **Step 1: Initialize the repo and package**

`git init` in `~/dev/graphrag`. `package.json`: `"name": "@graphrag/engine"`, `"version": "0.1.0"`, `"type": "module"`, `"main": "./dist/index.js"`, `"types": "./dist/index.d.ts"`, `"exports"` with `types` and `default` for `.`, `"files": ["dist"]`, `"engines": {"node": ">=22.12.0"}`, `"packageManager": "pnpm@9.12.0"`, scripts `build` (`tsc -p tsconfig.json`), `typecheck` (`tsc -p tsconfig.json --noEmit`), `test` (`vitest run`), `pack:vendor` (`pnpm build && pnpm pack --pack-destination dist-pack`). Dev dependencies only: `typescript@5.9.3`, `vitest@4.1.12`, `@types/node@^22`. `tsconfig.json`: strict, `module`/`moduleResolution` `NodeNext`, `target` `ES2023`, `declaration: true`, `outDir: dist`, `rootDir: src`, exclude `**/*.test.ts`. `.gitignore`: `node_modules`, `dist`, `dist-pack`. Keep `.claude/` and `.remember/` out of git: add both to `.gitignore`.

- [ ] **Step 2: Write the failing tests** in `src/keys.test.ts`

```ts
it("builds every key with its kind prefix", () => {
  expect(packageKey("npm", "@rag/core")).toBe("package:npm:@rag/core");
  expect(symbolKey("acme/api", "src/a.ts", "Foo.bar")).toBe(
    "symbol:acme/api:src/a.ts#Foo.bar",
  );
  expect(routeKey("API.Example.com", "get", "/v1/sources")).toBe(
    "route:api.example.com:GET /v1/sources",
  );
  expect(cfrKey(38, "4.10")).toBe("cfr:38:4.10");
  expect(personKey("A.Person@Example.COM")).toBe("person:a.person@example.com");
});
it("checks a key against its kind", () => {
  expect(isKeyOfKind("cfr_section", "cfr:38:4.10")).toBe(true);
  expect(isKeyOfKind("package", "cfr:38:4.10")).toBe(false);
  expect(isKeyOfKind("queue", "queue:")).toBe(false);
  expect(isKeyOfKind("queue", "queue:a\u0000b")).toBe(false);
  expect(isKeyOfKind("queue", "queue:" + "x".repeat(2048))).toBe(false);
});
it("derives display names from the key only", () => {
  expect(displayName({ kind: "package", key: "package:npm:react" })).toBe(
    "npm:react",
  );
  expect(displayName({ kind: "cfr_section", key: "cfr:38:4.10" })).toBe(
    "38:4.10",
  );
});
it("rejects invalid key parts", () => {
  expect(() => queueKey("")).toThrow();
  expect(() => personKey("not-an-email")).toThrow();
});
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `pnpm install && pnpm test -- keys`
Expected: FAIL (module `./keys.js` not found)

- [ ] **Step 4: Implement `src/model.ts`, `src/keys.ts`, `src/version.ts` and `src/index.ts`** (index re-exports all three)

Key builders throw `RangeError` on an empty part, a control character, a result over 2048 characters, or (for `personKey`) a value without exactly one `@`.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `pnpm test -- keys && pnpm typecheck`
Expected: PASS, no type errors

- [ ] **Step 6: Update `CLAUDE.md`**

Replace "Current state" with the real commands (`pnpm install`, `pnpm test`, `pnpm test -- <name>`, `pnpm typecheck`, `pnpm pack:vendor`). Replace "Related project: `../rag-system`" with: the host is `~/dev/generic-rag` (not `rag-system`); the design is `docs/superpowers/specs/2026-12-28-graphrag-design.md`; the plans are under `docs/superpowers/plans/`. Remove "Decisions to make before writing code" and point to the spec's decision log (§15).

- [ ] **Step 7: Commit**

```bash
git add package.json pnpm-lock.yaml tsconfig.json .gitignore src/model.ts src/keys.ts src/keys.test.ts src/version.ts src/index.ts CLAUDE.md docs/superpowers
git commit -m "feat: engine package with graph model and node keys"
```

### Task 2: Document graphs, validation and the store interface

**Files:**

- Create: `src/document-graph.ts`, `src/store.ts`
- Modify: `src/index.ts`
- Test: `src/document-graph.test.ts`

**Interfaces:**

- Consumes: Task 1 (`NodeRef`, `EdgeRef`, `EvidenceLocation`, `Confidence`, `isKeyOfKind`, `NODE_KINDS`, `EDGE_KINDS`).
- Produces:
  - `interface EvidenceSpec { target: { node: NodeRef } | { edge: EdgeRef }; location: EvidenceLocation; builder: string; builderVersion: number; confidence?: Confidence; detail?: Record<string, string | number | boolean> }`
  - `interface DocumentGraph { nodes: NodeRef[]; edges: EdgeRef[]; evidence: EvidenceSpec[] }`
  - `MAX_EVIDENCE_PER_DOCUMENT = 50_000` (my call: bounds one write transaction)
  - `type ValidationResult = { ok: true } | { ok: false; errors: string[] }`
  - `validateDocumentGraph(graph: DocumentGraph): ValidationResult`
  - `interface Citation { documentId: string; sourceId: string; externalId: string; location: EvidenceLocation; builder: string; confidence?: Confidence; detail: Record<string, string | number | boolean> }`
  - `interface VisibleNode { id: string; kind: NodeKind; key: string; displayName: string; evidence: Citation[]; evidenceTotal: number }`
  - `interface VisibleEdge { id: string; kind: EdgeKind; srcNodeId: string; dstNodeId: string; evidence: Citation[]; evidenceTotal: number }`
  - `MAX_CITATIONS_PER_ITEM = 20`: `evidence` holds at most this many citations (newest first), and `evidenceTotal` counts every visible one (spec §11)
  - `MAX_HOPS = 3`, `DEFAULT_NEIGHBORHOOD_LIMIT = 100`, `MAX_NEIGHBORHOOD_LIMIT = 500` (my call: the spec requires a cap and a hop limit, §11)
  - `interface NeighborhoodQuery { from: NodeRef; edgeKinds?: EdgeKind[]; direction: "out" | "in" | "both"; maxHops: 1 | 2 | 3; limit?: number; sourceIds?: string[] }`. `sourceIds` is the caller's own pick (a tool's `repo` argument, a knowledge base picked in the web app); it can only narrow what the visibility handle allows, never widen it.
  - `interface Neighborhood { nodes: VisibleNode[]; edges: VisibleEdge[]; truncated: boolean }`
  - `interface GraphStore<TVisibility> { replaceDocumentGraph(documentId: string, graph: DocumentGraph, build: { contentHash: string; engineVersion: string }): Promise<void>; deleteOrphans(): Promise<{ edges: number; nodes: number }>; findNode(visibility: TVisibility, ref: NodeRef, sourceIds?: string[]): Promise<VisibleNode | null>; neighborhood(visibility: TVisibility, query: NeighborhoodQuery): Promise<Neighborhood> }`

`detail` is per-document data (a symbol's kind, a dependency's version range). It lives on evidence, never on a node, because a node is shared across documents and must carry nothing a caller can't see (spec §7, "No merged descriptions").

- [ ] **Step 1: Write the failing tests** in `src/document-graph.test.ts`

```ts
const P = { kind: "package", key: "package:npm:react" } as const;
const R = { kind: "repo", key: "repo:acme/api" } as const;
const dep = { kind: "depends_on", src: R, dst: P } as const;
const ev = (target: EvidenceSpec["target"]) =>
  ({
    target,
    location: { lineStart: 3, lineEnd: 3 },
    builder: "manifest",
    builderVersion: 1,
  }) satisfies EvidenceSpec;

it("accepts a graph where every node and edge has evidence", () => {
  expect(
    validateDocumentGraph({
      nodes: [R, P],
      edges: [dep],
      evidence: [ev({ node: R }), ev({ node: P }), ev({ edge: dep })],
    }),
  ).toEqual({ ok: true });
});
it("rejects an edge whose endpoint is not in the graph", () => {
  const r = validateDocumentGraph({
    nodes: [R],
    edges: [dep],
    evidence: [ev({ node: R }), ev({ edge: dep })],
  });
  expect(r.ok).toBe(false);
});
it("rejects a node or edge with no evidence", () => {
  expect(
    validateDocumentGraph({
      nodes: [R, P],
      edges: [dep],
      evidence: [ev({ node: R }), ev({ node: P })],
    }).ok,
  ).toBe(false);
});
it("rejects evidence for something not in the graph, a key of the wrong kind, duplicates, and bad line ranges", () => {
  expect(
    validateDocumentGraph({
      nodes: [R],
      edges: [],
      evidence: [ev({ node: R }), ev({ node: P })],
    }).ok,
  ).toBe(false);
  expect(
    validateDocumentGraph({
      nodes: [{ kind: "queue", key: "package:npm:x" }],
      edges: [],
      evidence: [],
    }).ok,
  ).toBe(false);
  expect(
    validateDocumentGraph({
      nodes: [R, R],
      edges: [],
      evidence: [ev({ node: R })],
    }).ok,
  ).toBe(false);
  const bad = { ...ev({ node: R }), location: { lineStart: 5, lineEnd: 4 } };
  expect(
    validateDocumentGraph({ nodes: [R], edges: [], evidence: [bad] }).ok,
  ).toBe(false);
});
it("rejects more than MAX_EVIDENCE_PER_DOCUMENT evidence rows", () => {
  const many = Array.from({ length: MAX_EVIDENCE_PER_DOCUMENT + 1 }, () =>
    ev({ node: R }),
  );
  expect(
    validateDocumentGraph({ nodes: [R], edges: [], evidence: many }).ok,
  ).toBe(false);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm test -- document-graph`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement `validateDocumentGraph` in `src/document-graph.ts` and the types in `src/store.ts`**; re-export both from `src/index.ts`

Collect every error, don't stop at the first. Line numbers are integers ≥ 1; `lineEnd` ≥ `lineStart`; `chunkOrdinal` an integer ≥ 0; `builderVersion` an integer ≥ 1.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm test && pnpm typecheck`
Expected: PASS

- [ ] **Step 5: Build the vendored tarball**

Run: `pnpm pack:vendor`
Expected: `dist-pack/graphrag-engine-0.1.0.tgz` exists and `tar -tzf dist-pack/graphrag-engine-0.1.0.tgz` lists `package/dist/index.js` and `package/dist/index.d.ts` and no `src/` files

- [ ] **Step 6: Commit**

```bash
git add src/document-graph.ts src/document-graph.test.ts src/store.ts src/index.ts
git commit -m "feat: document graph validation and GraphStore interface"
```

---

## Part B: generic-rag (`~/dev/generic-rag-graph`)

### Task 3: Graph tables

**Files:**

- Create: `packages/db/drizzle/0034_graph_tables.sql`, `packages/db/src/schema-graph.ts`
- Modify: `packages/db/drizzle/meta/_journal.json` (one entry), `packages/db/src/index.ts` (export `schema-graph.js`)
- Test: `packages/db/src/graph-schema.live.test.ts`

**Interfaces:**

- Produces (Drizzle tables, exported from `@rag/db`): `graphNodes`, `graphEdges`, `graphEvidence`, `graphBuildState`.

Schema (exact):

| Table               | Columns                                                                                                                                                                                                                                                                                                    | Constraints and indexes                                                                                                                                                                                                                                                             |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `graph_nodes`       | `id uuid PK default gen_random_uuid()`, `kind text NOT NULL`, `key text NOT NULL`, `display_name text NOT NULL`, `created_at timestamptz NOT NULL default now()`                                                                                                                                           | `UNIQUE (kind, key)`                                                                                                                                                                                                                                                                |
| `graph_edges`       | `id uuid PK`, `src_node_id uuid NOT NULL`, `dst_node_id uuid NOT NULL`, `kind text NOT NULL`, `created_at timestamptz`                                                                                                                                                                                     | FKs to `graph_nodes(id)` `ON DELETE RESTRICT`; `UNIQUE (src_node_id, dst_node_id, kind)`; index `(dst_node_id, kind)`                                                                                                                                                               |
| `graph_evidence`    | `id bigserial PK`, `node_id uuid NULL`, `edge_id uuid NULL`, `document_id uuid NOT NULL`, `line_start int NULL`, `line_end int NULL`, `section text NULL`, `chunk_ordinal int NULL`, `builder text NOT NULL`, `builder_version int NOT NULL`, `confidence text NULL`, `detail jsonb NOT NULL default '{}'` | `CHECK ((node_id IS NULL) <> (edge_id IS NULL))`; `node_id`, `edge_id` FKs `ON DELETE RESTRICT`; `document_id` FK to `documents(id)` `ON DELETE CASCADE`; `confidence` CHECK in the five `Confidence` values; partial indexes on `node_id` and on `edge_id`; index on `document_id` |
| `graph_build_state` | `document_id uuid PK` (FK `documents(id)` `ON DELETE CASCADE`), `content_hash text NOT NULL`, `engine_version text NOT NULL`, `status text NOT NULL`, `cost_tokens int NOT NULL default 0`, `updated_at timestamptz NOT NULL default now()`                                                                | `status` CHECK in `('pending','done','failed','skipped')`                                                                                                                                                                                                                           |

`uuid` defaults use `gen_random_uuid()` (core in PG 16; no new extension). The migration's header comment says these tables hold only derived data and links to the spec.

- [ ] **Step 1: Write the failing live test** in `packages/db/src/graph-schema.live.test.ts` (own database, as in `acl-enforcement.live.test.ts`)

Tests: `deleting a document removes its evidence and build state`, `a node with evidence cannot be deleted` (expect a Postgres `23503` error), `evidence must target exactly one of a node or an edge` (expect `23514`), `an unknown confidence value is refused` (expect `23514`).

- [ ] **Step 2: Run it to verify it fails**

Run: `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag pnpm --filter @rag/db test -- graph-schema`
Expected: FAIL (relation `graph_nodes` does not exist)

- [ ] **Step 3: Write the migration, the journal entry and `schema-graph.ts`**

- [ ] **Step 4: Run it to verify it passes**

Run: same command as Step 2
Expected: PASS, 4 tests run (none skipped)

- [ ] **Step 5: Commit**

```bash
git add packages/db/drizzle/0034_graph_tables.sql packages/db/drizzle/meta/_journal.json packages/db/src/schema-graph.ts packages/db/src/index.ts packages/db/src/graph-schema.live.test.ts
git commit -m "feat(db): graph tables"
```

### Task 4: Graph visibility

**Files:**

- Create: `packages/db/src/graph-visibility.ts`
- Modify: `packages/db/src/index.ts`
- Test: `packages/db/src/graph-visibility.test.ts`

**Interfaces:**

- Consumes: `AuthorizationScope`, `enforcedAclPrincipals`, `effectiveSourceFilter` from `@rag/core`; `resolveNeverAllowLabelIds`, `servableDocumentPredicate` from `./label-enforcement.js`; `aclPredicate` from `./acl-enforcement.js`.
- Produces:
  - `interface GraphVisibility { enforcedSourceIds: string[] | null; aclPrincipals: string[] | null; excludedLabelIds: string[] }`
  - `resolveGraphVisibility(db: Db, scope: AuthorizationScope, neverAllowLabels: readonly string[], requestedSourceIds?: readonly string[]): Promise<GraphVisibility>`: `enforcedSourceIds` is `effectiveSourceFilter(requestedSourceIds, scope.enforcedSourceIds)`, exactly as `retriever.ts:80` does, so a pick outside the scope gives `[]` (deny-all); `aclPrincipals` from `enforcedAclPrincipals(scope)`; `excludedLabelIds` from `resolveNeverAllowLabelIds`.
  - `isGraphDenyAll(vis: GraphVisibility): boolean`: true when `enforcedSourceIds` is `[]`. Reads return empty before touching the database, as `hybridSearch` does.
  - `servableDocumentFilter(vis: GraphVisibility): SQL`: the `AND …` fragment over a row aliased `doc`, combining exactly the four filters `hybridSearch` uses: `doc.lifecycle_status = 'active'`, the enforced source filter (`doc.source_id IN (…::uuid)`, built with `sql.join` as in `hybrid-search.ts`), `servableDocumentPredicate(vis.excludedLabelIds)` and `aclPredicate(vis.aclPrincipals)`.
  - `visibleEvidenceExists(target: SQL, vis: GraphVisibility): SQL`: `EXISTS (SELECT 1 FROM graph_evidence ge JOIN documents doc ON doc.id = ge.document_id WHERE ${target} ${servableDocumentFilter(vis)})`, where `target` is a condition such as `ge.node_id = n.id`.

These are the only places graph reads get permission logic; Task 7 must not add any other.

- [ ] **Step 1: Write the failing unit tests** (render the SQL with Drizzle's dialect and assert on the text and parameters)

Tests: `admin visibility adds no source or ACL restriction` (no `source_id IN`, no `acl_mode`), `a scoped visibility filters by its sources` (contains `doc.source_id IN`, one parameter per source), `principals [] restricts to source-mode documents` (contains `doc.acl_mode = 'source'`), `the label and lifecycle filters are always present` (contains `doc.lifecycle_status = 'active'` and `doc.quarantined_at IS NULL` for every visibility, admin included), `an empty source list is deny-all` (`isGraphDenyAll` true), `a requested source pick narrows the scope` (scope {A,B} with pick [A] gives [A]; pick [C] gives [], deny-all; admin with pick [A] gives [A]).

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/db test -- graph-visibility`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement `graph-visibility.ts`**

- [ ] **Step 4: Run them to verify they pass**

Run: same as Step 2
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/db/src/graph-visibility.ts packages/db/src/graph-visibility.test.ts packages/db/src/index.ts
git commit -m "feat(db): graph visibility built from the retrieval filters"
```

### Task 5: Writing a document's graph

**Files:**

- Create: `packages/db/src/graph-write.ts`
- Modify: `packages/db/src/index.ts`
- Test: `packages/db/src/graph-write.live.test.ts`

**Interfaces:**

- Consumes: Task 3 tables.
- Produces:
  - `interface GraphNodeInput { kind: string; key: string; displayName: string }`
  - `interface GraphEdgeInput { kind: string; src: { kind: string; key: string }; dst: { kind: string; key: string } }`
  - `interface GraphEvidenceInput { target: { node: { kind: string; key: string } } | { edge: GraphEdgeInput }; lineStart: number | null; lineEnd: number | null; section: string | null; chunkOrdinal: number | null; builder: string; builderVersion: number; confidence: string | null; detail: Record<string, string | number | boolean> }`
  - `interface DocumentGraphRows { nodes: GraphNodeInput[]; edges: GraphEdgeInput[]; evidence: GraphEvidenceInput[] }`
  - `replaceDocumentGraphRows(db: Db, documentId: string, rows: DocumentGraphRows, build: { contentHash: string; engineVersion: string }): Promise<void>`

`@rag/db` takes plain rows and does not validate graph shape; the adapter (Task 8) validates with the engine first.

Algorithm (one transaction):

1. Delete the document's `graph_evidence` rows.
2. Insert nodes **sorted by `(kind, key)`** with `INSERT … ON CONFLICT (kind, key) DO NOTHING`, then `SELECT id, kind, key` for all of them. Use `DO NOTHING`, not `DO UPDATE`: `DO UPDATE` locks every existing row until commit, so all writes touching a shared node (a repo's `repo:` node, a popular package) would run one at a time. `display_name` never changes because it is derived from the key.
3. Insert edges **sorted by `(src_node_id, dst_node_id, kind)`** the same way.
4. Insert the evidence rows. Their foreign-key checks take a shared lock on each node and edge, which is what keeps Task 6's cleanup off them; shared locks don't block other writers.
5. Upsert `graph_build_state` with `status = 'done'`, the given hash and engine version.

If cleanup deleted a node or edge between steps 2–3 and step 4, the insert fails with `23503`. Roll back and retry the whole write, up to 3 attempts, then throw. The sort order prevents deadlocks between two writes inserting the same new nodes.

- [ ] **Step 1: Write the failing live tests**

Tests: `writes nodes, edges and evidence for a document`, `rewriting a document replaces its evidence but keeps shared nodes` (two documents evidence `package:npm:react`; rewriting one without it leaves the node with the other's evidence), `writing the same graph twice is idempotent` (row counts unchanged), `records build state as done with the hash and engine version`, `concurrent writes sharing nodes both commit` (20 documents written with `Promise.all`, each sharing the same 50 nodes in shuffled input order; all resolve, and the shared nodes each have 20 evidence rows), `writes into an existing shared node don't wait for each other` (with the hub node already present, hold one write's transaction open after step 4; a second write touching the same hub must commit within 2 seconds while the first is still open), `a write retries when cleanup deleted a node it selected` (inject a deletion between steps 3 and 4 through a test hook; the write commits on its second attempt).

- [ ] **Step 2: Run them to verify they fail**

Run: `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag pnpm --filter @rag/db test -- graph-write`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement `replaceDocumentGraphRows`**

- [ ] **Step 4: Run them to verify they pass**

Run: same as Step 2
Expected: PASS, 7 tests run

- [ ] **Step 5: Commit**

```bash
git add packages/db/src/graph-write.ts packages/db/src/graph-write.live.test.ts packages/db/src/index.ts
git commit -m "feat(db): replace a document's graph in one transaction"
```

### Task 6: Orphan cleanup

**Files:**

- Create: `packages/db/src/graph-orphans.ts`
- Modify: `packages/db/src/index.ts`
- Test: `packages/db/src/graph-orphans.live.test.ts`

**Interfaces:**

- Consumes: Task 3 tables, Task 5 `replaceDocumentGraphRows`.
- Produces: `deleteGraphOrphans(db: Db, opts?: { batchSize?: number }): Promise<{ edges: number; nodes: number }>` (default `batchSize` 1000).

Algorithm: first edges, then nodes, each in repeated batches until a batch deletes nothing. A batch is:

```sql
DELETE FROM graph_edges WHERE id IN (
  SELECT e.id FROM graph_edges e
  WHERE NOT EXISTS (SELECT 1 FROM graph_evidence ge WHERE ge.edge_id = e.id)
  LIMIT $batch FOR UPDATE SKIP LOCKED)
```

Nodes: the same, also requiring no edge with the node as `src_node_id` or `dst_node_id`. `SKIP LOCKED` passes over rows a write in flight has locked through its evidence foreign-key checks (Task 5, step 4), and lets two cleanup runs proceed without blocking each other. If a batch still fails with `23503` (a write attached evidence after the check), retry that batch once; a second failure is thrown.

- [ ] **Step 1: Write the failing live tests**

Tests: `deletes edges and nodes with no evidence`, `keeps a node that still has evidence or an edge`, `deleting a document then cleaning up removes what only it supported`, `cleanup never deletes a node a concurrent write is attaching to` (open a write that has inserted a node and its evidence and holds before commit; run `deleteGraphOrphans` concurrently; commit the write; the node and its evidence remain; then the reverse order, where cleanup deletes first and the write retries and still commits), `returns the counts it deleted`.

- [ ] **Step 2: Run them to verify they fail**

Run: `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag pnpm --filter @rag/db test -- graph-orphans`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement `deleteGraphOrphans`**

- [ ] **Step 4: Run them to verify they pass**

Run: same as Step 2
Expected: PASS, 5 tests run

- [ ] **Step 5: Commit**

```bash
git add packages/db/src/graph-orphans.ts packages/db/src/graph-orphans.live.test.ts packages/db/src/index.ts
git commit -m "feat(db): batched, lock-aware graph orphan cleanup"
```

### Task 7: Permission-filtered graph reads

**Files:**

- Create: `packages/db/src/graph-read.ts`
- Modify: `packages/db/src/index.ts`
- Test: `packages/db/src/graph-read.live.test.ts`

**Interfaces:**

- Consumes: Task 4 (`GraphVisibility`, `isGraphDenyAll`, `visibleEvidenceExists`, `servableDocumentFilter`), Task 5 (to seed tests).
- Produces:
  - `interface GraphCitationRow { documentId: string; sourceId: string; externalId: string; lineStart: number | null; lineEnd: number | null; section: string | null; chunkOrdinal: number | null; builder: string; confidence: string | null; detail: Record<string, string | number | boolean> }`
  - `interface GraphNodeRow { id: string; kind: string; key: string; displayName: string; evidence: GraphCitationRow[]; evidenceTotal: number }`
  - `interface GraphEdgeRow { id: string; kind: string; srcNodeId: string; dstNodeId: string; evidence: GraphCitationRow[]; evidenceTotal: number }`
  - `findVisibleGraphNode(db: Db, vis: GraphVisibility, ref: { kind: string; key: string }): Promise<GraphNodeRow | null>`
  - `visibleGraphNeighborhood(db: Db, vis: GraphVisibility, q: { from: { kind: string; key: string }; edgeKinds?: string[]; direction: "out" | "in" | "both"; maxHops: 1 | 2 | 3; limit: number }): Promise<{ nodes: GraphNodeRow[]; edges: GraphEdgeRow[]; truncated: boolean }>`

Rules (spec §10):

- A node is visible when `visibleEvidenceExists(ge.node_id = n.id)`.
- An edge is visible when `visibleEvidenceExists(ge.edge_id = e.id)` **and** both endpoints are visible.
- Returned `evidence` lists only citations whose document passes `servableDocumentFilter`, at most 20 per node or edge (newest evidence first); `evidenceTotal` counts all visible ones.
- The start node must be visible, or the result is empty.
- Traversal is a recursive CTE that only follows visible edges, tracks a path array to stop cycles, caps depth at `maxHops`, and de-duplicates nodes and edges. It fetches `limit + 1` nodes to set `truncated`.
- `limit` is clamped to `1…500`. `isGraphDenyAll` returns empty without a query.

- [ ] **Step 1: Write the failing live tests**

Seed: one label allowed by policy (as in `acl-enforcement.live.test.ts`); sources A and B; documents in each; a small graph spanning both.

Tests:

- `finds a visible node with only visible citations`
- `an edge whose only evidence was replaced is hidden before cleanup`
- `an edge to a node seen only in another source is hidden`
- `cycles terminate without duplicates`
- `respects maxHops and edge kinds and direction`
- `hub neighborhoods truncate at the limit` (a hub with 600 neighbors; `limit: 500` returns 500 nodes and `truncated: true`)
- `an invisible start node returns the same empty result as a missing one`
- `citations are capped at 20 with the total count` (a node with 50 visible and 10 hidden evidence rows returns 20 citations and `evidenceTotal: 50`)

- [ ] **Step 2: Run them to verify they fail**

Run: `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag pnpm --filter @rag/db test -- graph-read`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement `graph-read.ts`**

- [ ] **Step 4: Run them to verify they pass**

Run: same as Step 2
Expected: PASS, 8 tests run

- [ ] **Step 5: Commit**

```bash
git add packages/db/src/graph-read.ts packages/db/src/graph-read.live.test.ts packages/db/src/index.ts
git commit -m "feat(db): permission-filtered graph node and neighborhood reads"
```

### Task 8: The leak test (release blocker)

**Files:**

- Test: `packages/db/src/graph-leak.live.test.ts`

**Interfaces:**

- Consumes: Tasks 4, 5, 6, 7; `upsertDocument`, `replaceDocumentAcl`, `createLabel`, `appendPolicyVersion`, `createSource` from `@rag/db`.

Each case asserts with `findVisibleGraphNode` **and** `visibleGraphNeighborhood`, and pairs the forbidden caller with one that can see the item. "Hidden" means exactly the result a missing item gives.

- [ ] **Step 1: Write the tests**
  - `a caller scoped to A gets nothing that only B supports`: node, edge, citation and node key.
  - `a caller who picks source A gets nothing from source B`: scope {A, B}, pick [A]; also a pick of a source outside the scope sees nothing.
  - `a node in A and B shows A's caller only A's citations, and no edge only B supports`
  - `an inactive document's graph is hidden`
  - `a quarantined document's graph is hidden`
  - `a label tightening hides the graph on the next read`: `appendPolicyVersion` drops the label.
  - `a document-mode ACL hides the graph from other users`: U1 sees it, U2 doesn't.
  - `principals [] (a static token) sees only source-mode documents' graph`
  - `an empty source scope sees nothing; admin sees everything`
  - `a deleted document's graph is gone, and cleanup removes what only it supported`

- [ ] **Step 2: Run them**

Run: `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag pnpm --filter @rag/db test -- graph-leak`
Expected: PASS, 10 tests run. A failure here is a bug in Task 4 or 7: fix it there, never in the test.

- [ ] **Step 3: Commit**

```bash
git add packages/db/src/graph-leak.live.test.ts
git commit -m "test(db): graph leak test across every permission filter"
```

### Task 9: The volume test

**Files:**

- Test: `packages/db/src/graph-volume.live.test.ts`

**Interfaces:**

- Consumes: Task 7 reads; Task 4 visibility.

Gated by **both** `TEST_DATABASE_URL` and `GRAPH_VOLUME_ROWS`, the number of evidence rows to generate. Set `GRAPH_VOLUME_ROWS=1000000` for a local run, and `30000000` for the spec's expected size ("tens of millions", §13).

Seed with SQL `generate_series`, not row-by-row inserts:

- 200 sources × 1,500 documents;
- nodes and edges with a few hub nodes (degree ≥ 5,000);
- half the documents in `document` ACL mode.

`ANALYZE` the tables afterwards.

- [ ] **Step 1: Write the test**

Tests:

- `neighborhood reads use indexes`: `EXPLAIN` each query shape (1, 2 and 3 hops; a hub and a typical node; admin and a scoped caller). Assert that no plan contains `Seq Scan on graph_evidence` or `Seq Scan on graph_edges`.
- `reports latency`: run each shape 20 times and log p50 and p95 through pino. No timing threshold: the spec sets none, so the numbers go into this plan's handoff note.

- [ ] **Step 2: Run it**

Run: `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag GRAPH_VOLUME_ROWS=1000000 pnpm --filter @rag/db test -- graph-volume`
Expected: PASS. Without `GRAPH_VOLUME_ROWS` the suite is skipped. If a plan shows a sequential scan, add the missing index in a new migration `0035_…` (never edit `0034` once committed) and re-run.

- [ ] **Step 3: Commit**

```bash
git add packages/db/src/graph-volume.live.test.ts
git commit -m "test(db): graph volume test with index-usage checks"
```

### Task 10: The `@rag/graph` adapter

**Files:**

- Create: `packages/graph/vendor/graphrag-engine-0.1.0.tgz` (copied from `~/dev/graphrag/dist-pack/`; it lives under `packages/` because every app Dockerfile copies `packages` but no top-level `vendor/`), `packages/graph/package.json`, `packages/graph/tsconfig.json`, `packages/graph/AGENTS.md`, `packages/graph/src/store.ts`, `packages/graph/src/errors.ts`, `packages/graph/src/index.ts`
- Test: `packages/graph/src/store.test.ts`, `packages/graph/src/store.live.test.ts`

**Interfaces:**

- Consumes: `@graphrag/engine` (Task 2: `GraphStore`, `DocumentGraph`, `validateDocumentGraph`, `displayName`, `MAX_NEIGHBORHOOD_LIMIT`, `DEFAULT_NEIGHBORHOOD_LIMIT`); `@rag/db` (Tasks 4–7); `AuthorizationScope` from `@rag/core`.
- Produces:
  - `class InvalidDocumentGraphError extends Error { readonly errors: string[] }`
  - `createGraphStore(db: Db, opts: { neverAllowLabels: readonly string[] }): GraphStore<AuthorizationScope>`

Behavior:

- `replaceDocumentGraph` calls `validateDocumentGraph` and throws `InvalidDocumentGraphError` on failure, before touching the database. It sets `displayName` from the engine's `displayName(ref)`, never from builder input, and maps to `DocumentGraphRows` (absent location fields become `null`).
- `findNode` and `neighborhood` call `resolveGraphVisibility(db, scope, opts.neverAllowLabels, sourceIds)` and then the `@rag/db` reads. `neighborhood` defaults `limit` to `DEFAULT_NEIGHBORHOOD_LIMIT` and clamps it to `MAX_NEIGHBORHOOD_LIMIT`.
- Results map back to the engine types.

`packages/graph/package.json`: `"name": "@rag/graph"`, private, `"type": "module"`, with the same `build`, `typecheck` and `test` scripts as `@rag/db`. Dependencies: `"@graphrag/engine": "file:./vendor/graphrag-engine-0.1.0.tgz"`, `"@rag/core": "workspace:*"`, `"@rag/db": "workspace:*"`. `pnpm install` updates the lockfile; commit it.

`AGENTS.md` states:

- the package boundary: the engine stays free of labels and ACLs, and all permission logic lives in `@rag/db` `graph-visibility.ts`;
- the vendored tarball is temporary until an air-gapped registry is chosen;
- how to refresh it: rebuild with `pnpm pack:vendor` in `~/dev/graphrag`, copy, bump the filename and dependency, run `pnpm install`.

- [ ] **Step 1: Write the failing tests**

Unit tests (`store.test.ts`, with a stub `Db` that records calls):

- `rejects an invalid graph without touching the database`
- `display names come from the key, not the input`
- `neighborhood limit defaults to 100 and is clamped to 500`
- `source picks are passed through to visibility`

Live test (`store.live.test.ts`):

- `round-trips a document graph through the engine interface`: write with an admin scope, read back with a scope for the source, and get nothing with a scope for another source.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm install && pnpm --filter @rag/graph test`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement `store.ts`, `errors.ts` and `index.ts`**

- [ ] **Step 4: Run the package and workspace checks**

Run: `pnpm -r build && TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag pnpm --filter @rag/graph test && pnpm typecheck && pnpm lint && pnpm format:check`
Expected: all pass, and the live test runs (it isn't skipped)

- [ ] **Step 5: Confirm the Docker images still build**

Run: `docker build -f apps/worker/Dockerfile -t rag-worker:graph-check .` (and the same for `apps/api` and `apps/mcp`)
Expected: all three build. Their `pnpm install --frozen-lockfile` covers the whole workspace, so a tarball the image can't see fails here. Plan 2 repeats this once the worker imports `@rag/graph`.

- [ ] **Step 6: Commit**

```bash
git add packages/graph pnpm-lock.yaml
git commit -m "feat(graph): @rag/graph adapter implementing the engine GraphStore"
```

### Task 11: Decision record D-45

**Files:**

- Modify: `docs/architecture/DECISIONS.md` (index table row, a new `### D-45` section, and a pointer in D-36's Graph RAG entry), `docs/architecture/ARCHITECTURE.md` (the package table: add `@rag/graph`; the tables list: add the four graph tables)

- [ ] **Step 1: Write D-45, "GraphRAG engine hosted through `@rag/graph`, superseding the Graph RAG rejection in D-36"**

Use the existing record format: Date 2026-12-28, Decision, Why, Rejected, Consequences, Status `active`, Source (the spec path in `~/dev/graphrag`). Content comes from spec §5 and §15:

- Decision: approach C1, plain Postgres tables, and visibility computed at query time from evidence documents through the existing four filters.
- Rejected: approaches A, B and C2, Apache AGE and Neo4j, each with its reason.
- Consequences: agents get graph tools through MCP; users get graph context in `ask` only where an admin turns on the per-knowledge-base switch (off by default, Plan 2); graph reads follow knowledge bases through the caller's scope and source pick.

In D-36, mark the Graph RAG item as superseded by D-45 without deleting it.

- [ ] **Step 2: Check the docs**

Run: `pnpm format:check`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add docs/architecture/DECISIONS.md docs/architecture/ARCHITECTURE.md
git commit -m "docs: D-45 GraphRAG engine supersedes the Graph RAG rejection in D-36"
```

---

## Done when

- `~/dev/graphrag`: `pnpm test && pnpm typecheck` pass, and `dist-pack/graphrag-engine-0.1.0.tgz` builds.
- `~/dev/generic-rag-graph` on `feat/graph-foundation`: `pnpm -r build && pnpm -r --filter '!@rag/*e2e' run test` passes with `TEST_DATABASE_URL` set, and the graph live suites run rather than skip. Plus `pnpm typecheck`, `pnpm lint` and `pnpm format:check` pass.
- The leak test passes, and the volume test's p50 and p95 numbers are recorded in the handoff note.
- Nothing calls the new code yet, so generic-rag's existing behavior is unchanged. No branch is pushed and no PR is opened without the owner's go-ahead.
