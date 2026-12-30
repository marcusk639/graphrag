# Plan 2: eCFR end-to-end slice — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the eCFR graph from the existing govinfo connector and use it in three places: in `ask` behind a per-knowledge-base admin switch that is off by default, in a `cfr_references` tool, and in a `graph_answer` tool. Then run the first per-knowledge-base evaluation on real eCFR questions, to prove or disprove the answer-quality gain before the code path is built (spec §14 step 2).

**Architecture:** The engine (`~/dev/graphrag`) moves to 0.2.0 and gains five things:

- **A builder registry.** `GraphBuilder`, `runBuilders` and `graphBuildVersion`.
- **The eCFR builder.** It covers section hierarchy, "§" citations and definitions.
- **A "home" flag on evidence.** It marks the evidence that comes from a node's own document.
- **Two new `GraphStore` reads.** `homeNodes` and `homeCitations`.
- **`planGraphContext`.** A store-agnostic planner. Given the documents `ask` retrieved, it returns the cited documents to add.

generic-rag makes the following changes:

- **Three switches.**
  - `GRAPH_ENABLED` is the global switch.
  - `sources.graph_build`, per source, says whether the source's graph is built.
  - `knowledge_base_settings.graph_ask`, per knowledge base, says whether `ask` adds graph context for that knowledge base's callers.

  One migration adds both columns, plus `graph_evidence.home`. Only an admin can change either per-item switch.

- **Jobs.** Two pg-boss jobs. `rag.graph_reconcile`, per source, finds documents whose graph is missing or stale and enqueues `rag.graph_extract`. `rag.graph_extract`, per document, runs the builders and writes the graph.
- **Graph context in `ask`.** It is inserted between neighbour expansion and `screenForGeneration` in `askQuestion`.
- **Two tools and their routes.** `cfr_references` and `graph_answer`, each with an MCP tool, an `@rag/services` function and an API route.
- **The connector.** The eCFR connector keeps inline text in document order, so definitions can be parsed. It ships only if `pnpm eval` shows ordinary answers are no worse.
- **The evaluation.** `pnpm eval:graph` runs each gold question twice in-process, without and with graph context, under one knowledge base's scope.

Every read still goes through `@rag/db` `graph-visibility.ts`.

**Not in this plan:**

- Builders: code, manifests, service calls, connector metadata and prose (Plans 5–10).
- The git connector.
- `rag.graph_link`, cross-document term linking (so no `uses_term` edges yet; see "Deviations") and orphan cleanup scheduling (Plan 7). Until then, orphans are invisible: a node or edge without evidence is never returned.
- `rag.graph_summarize` and summaries.
- The `source_acl` branch of the ACL filter (Plan 3). Graph reads inherit it through `aclPredicate`.
- Code-graph tools.
- A first-class knowledge base. That is separate generic-rag work (spec §5). `knowledge_base_settings` is keyed by consumer id and moves into it when it lands.
- The timing side channel. A hidden node may answer at a different speed than a missing one (Plan 1 ledger); it stays out of scope here, and this plan's decision record (Task 19) records it.

**Tech Stack:** TypeScript 5.9.3, Node ≥22.12, pnpm 9.12.0, Vitest 4.1.12, Drizzle ORM 0.45 with hand-written SQL migrations, Postgres 16 (`pgvector/pgvector:pg16` locally), pg-boss 12.41, fast-xml-parser 5.

**Spec:** `docs/superpowers/specs/2026-12-28-graphrag-design.md`: §5 (knowledge bases), §8 (eCFR builder and unindexed sections), §9 (build flow and off switch), §10 (screening and audit), §11 (tools and graph context in `ask`), §13 (evaluation and volume test) and §14 step 2. Plan index: `docs/superpowers/plans/2026-12-28-graphrag-plan-index.md`. Plan 1 ledger: `~/dev/generic-rag-graph/.superpowers/sdd/2026-12-28-plan-01-graph-foundation/progress.md`.

## Owner decisions (2026-12-29)

1. **The eCFR connector fix is in.** It is gated by `pnpm eval`, not by a separate approval: it ships only if ordinary answers are no worse (Task 14). It is the one approved change to `ask` that shows up with every graph switch off.
2. **Building is switched per source; `ask` is switched per knowledge base.** Graph context in `ask` applies only when the caller's knowledge base has its switch on, and only from sources whose graph is built.
3. **The implementer drafts the gold set; the owner's team corrects and approves it.** The questions come from `AUDIT_LOG_CONTENT=full` audit rows. The evaluation counts only after that approval, and the gold set stays outside every repo (Task 19).

## Global Constraints

- **Engine branch.** In `~/dev/graphrag`: `git -C ~/dev/graphrag switch -c feat/engine-ecfr feat/engine-core`. The engine has no remote. Every Part A path is relative to `~/dev/graphrag`. The code lives at the repo root `src/`.
- **generic-rag worktree.** Branch `feat/graph-ecfr` in a new worktree `~/dev/generic-rag-ecfr`, based on `origin/main`. PR #23 (Plan 1) is merged there as `0e51338`. Never touch the `~/dev/generic-rag` checkout; another session holds it.

  ```bash
  git -C ~/dev/generic-rag-graph fetch origin
  git -C ~/dev/generic-rag-graph worktree add ../generic-rag-ecfr -b feat/graph-ecfr origin/main
  ```

  Every Part B path is relative to `~/dev/generic-rag-ecfr`. On a fresh worktree, run `pnpm install && pnpm -r build` before any test.

- **Read first.** Read these before touching each area:
  - the root `AGENTS.md` and `docs/agents/*.md`
  - the `AGENTS.md` of each package a task touches: `packages/db`, `packages/graph`, `packages/ingestion`, `packages/connectors`, `packages/services`, `apps/worker`, `apps/mcp` and `apps/api`
- **Database access only through `@rag/db`.** `@rag/db` must not import `@graphrag/engine`. All permission SQL is composed from `graph-visibility.ts` (`servableDocumentFilter`, `visibleEvidenceFrom`, `visibleNodeExists`, `visibleEdgeCondition`). A new read must not restate a filter.
- **Migrations.** Add one forward-only, hand-written migration: `packages/db/drizzle/0035_graph_ecfr.sql`, with journal idx 34 and `when` 1812000000000. The tail on `origin/main` today is idx 33, `0034_graph_tables`, `when` 1811000000000, and the new `when` must be strictly greater. Plans 3, 4 and 6 may add migrations in parallel. Before merging, rebase, take the next free number and a larger `when`, and renumber this file, its journal entry and its `migration-guard.test.ts` case together. (By the index's build order the other migrations are expected as Plan 3 `0036`, Plan 6 `0037`, Plan 10 `0038`, Plan 7 `0039` and Plan 8 `0040`; the numbers are always taken at execution time.)
- **Decision record.** Take the next free `D-<nn>` in `docs/architecture/DECISIONS.md` at execution time (expected D-46: Plans 2, 3, 4, 6, 11, 9, 10, 7, 8 and 12 each add one, in that build order). This plan writes D-46 below; substitute the number taken.
- **Engine changes are breaking for `@rag/graph`.** This plan bumps the engine to the next free minor at execution time, expected **0.2.0** (by build order, Plans 9, 10, 7 and 8 expect 0.3.0, 0.4.0, 0.5.0 and 0.6.0). If another plan has already taken 0.2.0, use the next minor version. In the same change:
  - re-run `pnpm pack:vendor`
  - replace `packages/graph/vendor/graphrag-engine-*.tgz` and the `@graphrag/engine` dependency path
  - run `pnpm install`, which updates `pnpm-lock.yaml`
  - record the tarball's sha256 in `packages/graph/AGENTS.md`
- **Test database.** Create it once: `psql postgres://rag:rag@localhost:5432/postgres -c 'CREATE DATABASE rag_graph_plan02'`. Then run with `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan02`. Live tests create and drop their own child databases from it, as `graph-test-db.ts` does. Never use the shared `rag` database.
- **800-line hard cap per file** (pre-commit hook). These files are near it:
  - `packages/core/src/config-schema.ts` (770 lines) and `packages/core/src/config.ts` (703): each gets one line; the rest goes in new files.
  - `packages/runtime/src/index.ts` (734): at most +10 lines.
  - `packages/services/src/ask.ts` (626).
  - `packages/ingestion/src/pipeline.ts` (785): **not touched** by this plan.
- **Tests.** Tests are colocated, and DB tests are `*.live.test.ts`, skipped without `TEST_DATABASE_URL`.
- **Permission tests.** Every "can see" assertion is paired with an identity that sees nothing. A forbidden item looks exactly like a missing one: reads return `null` or empty, never an error.
- **No document content or node keys in logs.** Log ids, counts and error names only. Use pino, never `console.*`. Don't create or edit lint or formatter configs; a hook blocks them. Don't edit `.env`. `env.example` is documentation: edit it, and if a hook blocks the edit, stop and tell the owner.
- **The off state is unchanged.**
  - When `GRAPH_ENABLED=false`: no graph job is enqueued and a queued one does nothing, the graph tools and routes are not registered, and `ask` makes no graph read.
  - When a source's build switch is off: nothing is built for it, and every graph read ignores it.
  - When a knowledge base's `ask` switch is off: `ask` for its callers makes no graph read.
  - **The one approved exception is Task 14.** Its connector change alters the stored text of every eCFR section. That change shows up in `ask` whatever the switches say, which is why Task 14 is gated by `pnpm eval`.
- **Retrieval-affecting changes.** Task 14 (the connector) and Task 15 (`ask`) also need `pnpm eval` before they ship (root `AGENTS.md`).
- **Commits.** Use the conventional format with scopes (`feat(db):`, `test(services):`, …) and stage files by name. No attribution lines in commit messages.

## Settled here (spec §16 and the owner's switch decision, my calls)

- **Names.**
  - `sources.graph_build boolean NOT NULL DEFAULT false`.
  - `graph_evidence.home boolean NOT NULL DEFAULT false`, with partial indexes `graph_evidence_home_document_idx (document_id) WHERE home` and `graph_evidence_home_node_idx (node_id) WHERE home`.
  - A new table `knowledge_base_settings (consumer_id text PRIMARY KEY, graph_ask boolean NOT NULL DEFAULT false, updated_by text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`.
  - Node kind `cfr_part`, with key prefix `cfrpart`. Term keys are `term:<scope>#<normalized term>`; for eCFR the scope is `cfr:<title>:<part>`.
- **Where the knowledge-base switch lives.** generic-rag has no consumers table. Consumers and their knowledge bases live in configuration: `CONSUMER_KNOWLEDGE_BASES` parses to `config.auth.knowledgeBases`, a map from consumer id to source ids. So the switch gets its own table, keyed by consumer id as text, following `consumer_prompts.consumer_id`. It holds no source list, so configuration stays the only place that grants sources. A row for a consumer that is no longer configured has no effect.
- **The caller's knowledge base.** It is the principal's `consumerId` when that id is a key of `config.auth.knowledgeBases`. This is the same lookup `resolveAuthorizationScopeWithAge` uses to narrow scope. A caller with no knowledge base gets no graph context in `ask`: an admin token without a consumer, or a user who picks sources per request.
- **The two per-item switches.**
  - **Build, per source.** `POST /sources/:id/graph { build: boolean }`, admin only. Turning it on enqueues the reconcile, which is the backfill. Turning it off stops new builds and hides the source from every graph read. Its rows stay until a rollback truncates the graph tables.
  - **Ask, per knowledge base.** `PUT /admin/consumers/:consumerId/graph { ask: boolean }` and `GET` on the same path, admin only. A consumer id that is not a key of `config.auth.knowledgeBases` is 404. With the switch on, `ask` adds graph context only from the caller's sources whose build switch is on.
  - **The graph tools need no knowledge-base switch.** Calling `cfr_references` or `graph_answer` is itself the opt-in. They need `GRAPH_ENABLED` and read only built sources inside the caller's scope.
  - **No separate end-user flag.** The per-knowledge-base switch replaces the earlier `GRAPH_ASK_FOR_USERS` idea.
- **pg-boss settings.**

  | Job                   | Policy    | Singleton key                | Retries                    | Expiry | Worker                                                                                 |
  | --------------------- | --------- | ---------------------------- | -------------------------- | ------ | -------------------------------------------------------------------------------------- |
  | `rag.graph_extract`   | `stately` | `graph:<documentId>`         | 3, delay 30 s with backoff | 300 s  | batch `GRAPH_EXTRACT_BATCH_SIZE` (default 5), processed serially, `localConcurrency` 1 |
  | `rag.graph_reconcile` | `stately` | `graph-reconcile:<sourceId>` | 2, delay 60 s with backoff | 1800 s | batch 1                                                                                |

  Both keep completed jobs for 24 h, like the other queues.

- **Tools.**
  - `cfr_references { section?, term?, part?, title=38, direction="both", sourceIds?, limit=50 }`
  - `graph_answer { question, topK?, sourceIds?, filter?, history? }`, the same shape as `ask`.

  The routes are `POST /graph/cfr-references` and `POST /graph/answer`. The audit endpoints are `cfr_references` and `graph_answer`.

- **Logging an invalid graph.** It logs `errorCount` only. `InvalidDocumentGraphError` messages contain node keys, and they never reach a log (Plan 1 ledger).

## Deviations from the spec text (flagged for the owner)

1. **The trigger is the end of a sync, not `ingestOne`.** §9.1 says `ingestOne` enqueues the extract job when content changed. Instead, a finished sync enqueues `rag.graph_reconcile`, which compares `documents.content_hash` and the build version against `graph_build_state`. This keeps `ingestOne` and `pipeline.ts` (785 lines) untouched. It also catches engine-version and builder-version changes for unchanged documents, which an `ingestOne` hook can't. The cost is that graph builds lag until the sync's last continuation.
2. **Backfill is the switch.** §9.5 asks for a one-off command. Turning a source's build switch on (`POST /sources/:id/graph`) enqueues the reconcile, which is that backfill. No new CLI and no Dockerfile changes are needed.
3. **Unindexed sections carry home-less evidence.** §8 says an unindexed section's node "has no document evidence of its own", but the engine requires evidence for every node (Plan 1 ledger). So the citing document writes evidence for the cited node with `home: false`. "Indexed" means the caller can see a `home: true` citation, from the section's own document. The node stays visible only through the citing evidence, which is what §8 intends.
4. **No `uses_term` yet.** "Section uses term" needs every defined term in the scope, which is a cross-document pass. It arrives with `rag.graph_link` (Plan 7). This plan writes `defines_term` only.
5. **Builder selection by content.** Builders are chosen by content signals, not connector kind (§8): the eCFR builder applies when the metadata carries a CFR title, part and section and the text opens with "§". `documents.content_type` is a business classification (`sop`, `template`, …), not a format, so it can't select builders.

## Review Focus

1. **The knowledge base's `ask` switch is off.** `ask` must behave exactly as today, with no graph query at all. Test: Task 15, `ask with the knowledge base switch off makes no graph read and builds the same context`.
2. **Two knowledge bases share one built source, and only one has its switch on.** Only that one gets graph context. Test: Task 15, `two knowledge bases sharing one built source: only the one switched on gets graph context`.
3. **A caller with no knowledge base.** An admin token without a consumer, or a per-request source pick, gets no graph context in `ask`. Test: Task 15, `a caller with no knowledge base gets no graph context`.
4. **A section cited in one knowledge base lives in another knowledge base's source.** No graph passage, citation or source name may come from outside the caller's knowledge base. Tests: Task 15, `graph context never adds a passage from outside the caller's knowledge base`; Task 17, `a citation outside the knowledge base fails the run`.
5. **A source in the knowledge base is not built, or its build switch was turned off after a build.** Graph context and the graph tools must ignore it. Tests: Task 15, `uses only sources whose build switch is on`; Task 16, `reads nothing from sources whose build switch is off`.
6. **A graph-added passage carries a blocked identifier.** It is screened out like any chunk. Test: Task 15, `graph passages are screened before generation`.
7. **A section is cited only from a document the caller can't see.** The section doesn't exist for that caller. It must not show up as "not indexed". Tests: Task 8, `a section cited only from a hidden document is invisible, not "not indexed"`; Task 16, `marks a cited section without a visible home as not indexed`.
8. **A section has more than 20 newer citations.** Its home citation must still be found. Test: Task 8, `a node's home citation is found behind 20 newer citations`.
9. **A document is deleted, quarantined or switched off between enqueue and run.** The job does nothing and writes nothing. Tests: Task 12, `a document deleted before the job runs is a no-op`, `a quarantined document is not built`, `a source whose build switch is off is not built`.
10. **A builder produces an invalid graph.** The document is marked `failed` without a retry, and the log line holds no key. Test: Task 12, `an invalid graph is recorded as failed and the log holds no keys`.
11. **Reconciles repeat.** They must not re-enqueue work that is done or failed for the same content and version, and a new build version must re-run every document. Test: Task 9, `listStaleGraphDocuments returns missing, changed and out-of-version documents only`.
12. **Graph failures never fail ingestion.** Test: Task 13, `a failed reconcile enqueue does not fail the sync`.
13. **Only an admin can change either switch.** Tests: Task 13, `a scoped caller cannot change a source's build switch`, `a non-admin cannot read or change a knowledge base's ask switch` and `an unconfigured knowledge base is 404`.
14. **The connector change makes ordinary answers worse.** Then Task 14 does not ship. Gate: Task 14 Step 4, `pnpm eval` before and after, both recorded in the commit body.

---

## Part A: the engine (`~/dev/graphrag`)

### Task 1: Model 0.2.0 — part nodes, term keys and home evidence

**Files:**

- Modify: `src/model.ts`, `src/keys.ts`, `src/document-graph.ts`, `src/store.ts`, `src/version.ts`, `package.json`
- Test: `src/keys.test.ts`, `src/document-graph.test.ts`

**Interfaces:**

- Produces:
  - `NODE_KINDS` gains `"cfr_part"`, appended at the end.
  - `cfrPartKey(title: number, part: string): string` → `cfrpart:<title>:<part>`
  - `termKey(scope: string, term: string): string` → `term:<scope>#<normalized>`. Normalization: NFC, lower-cased, whitespace collapsed to one space, trimmed, and leading and trailing quotes and punctuation removed (`"“”'‘’.,;:`). `RangeError` when the result is empty.
  - `parseTermKey(key: string): { scope: string; term: string } | null`, which splits on the **last** `#`.
  - `EvidenceSpec.home?: boolean`: this evidence comes from the node's own document (a section's own text, the definition itself).
  - `Citation.home: boolean`, which is now required.
  - `ENGINE_VERSION = "0.2.0"`, with `package.json` `"version": "0.2.0"`.

Validation adds two rules: `home` must be a boolean when present, and `home` is allowed only on node evidence. A violation produces `evidence <i>: home applies only to node evidence`.

- [ ] **Step 0: Record the baseline.** Run `pnpm test && pnpm typecheck` on `feat/engine-ecfr` before any change. Note any test that already fails in the task's commit message, and do not count it against this task.
- [ ] **Step 1: Write the failing tests**

```ts
// src/keys.test.ts
it("builds part and term keys", () => {
  expect(cfrPartKey(38, "3")).toBe("cfrpart:38:3");
  expect(termKey("cfr:38:3", '  "Veteran"  ')).toBe("term:cfr:38:3#veteran");
  expect(termKey("cfr:38:3", "Service  Connected")).toBe(
    "term:cfr:38:3#service connected",
  );
  expect(parseTermKey("term:cfr:38:3#veteran")).toEqual({
    scope: "cfr:38:3",
    term: "veteran",
  });
  expect(displayName({ kind: "cfr_part", key: "cfrpart:38:3" })).toBe("38:3");
  expect(() => termKey("cfr:38:3", ' "" ')).toThrow(RangeError);
});

// src/document-graph.test.ts
it("rejects home on edge evidence", () => {
  const r = validateDocumentGraph(graphWithEdgeEvidence({ home: true }));
  expect(r).toEqual({
    ok: false,
    errors: [expect.stringContaining("home applies only to node evidence")],
  });
});
it("accepts home on node evidence", () => {
  expect(validateDocumentGraph(graphWithNodeEvidence({ home: true })).ok).toBe(
    true,
  );
});
```

- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- keys document-graph`. Expected: FAIL (`cfrPartKey` is not exported).
- [ ] **Step 3: Implement.** Add `cfr_part: "cfrpart"` to `PREFIX`, the three key functions, the `home` field and its validation, and bump the version. `Citation.home` makes `store.ts` consumers fail to compile until Task 10, which is expected.
- [ ] **Step 4: Run them to verify they pass.** Run `pnpm test && pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add src/model.ts src/keys.ts src/keys.test.ts src/document-graph.ts src/document-graph.test.ts src/store.ts src/version.ts package.json
git commit -m "feat: cfr_part nodes, term keys and home evidence (engine 0.2.0)"
```

### Task 2: The builder registry

**Files:**

- Create: `src/builder.ts`
- Modify: `src/index.ts`
- Test: `src/builder.test.ts`

**Interfaces:**

- Consumes: Task 1 (`DocumentGraph`, `ENGINE_VERSION`).
- Produces:

```ts
export interface BuilderInput {
  documentId: string;
  externalId: string;
  title: string;
  mimeType: string;
  /** The stored, already redacted markdown (`documents.markdown`). */
  markdown: string;
  /** Connector metadata `extra`, primitive values only; the host drops the rest. */
  attributes: Readonly<Record<string, string | number | boolean>>;
}
export interface GraphBuilder {
  /** `^[a-z][a-z0-9-]*$`, unique in a registry. */
  readonly name: string;
  /** Integer ≥ 1. Raising it re-runs the builder on every document (spec §8). */
  readonly version: number;
  /** Chosen by content, never by connector (spec §8). */
  appliesTo(input: BuilderInput): boolean;
  build(input: BuilderInput): DocumentGraph;
}
export interface BuilderRun {
  graph: DocumentGraph;
  builders: string[];
}
export function assertBuilderRegistry(builders: readonly GraphBuilder[]): void;
export function runBuilders(
  builders: readonly GraphBuilder[],
  input: BuilderInput,
): BuilderRun;
/** `${ENGINE_VERSION}+${name}@${version}` for each builder, sorted by name, joined by "+". */
export function graphBuildVersion(builders: readonly GraphBuilder[]): string;
```

`runBuilders` runs every builder that applies, in registry order. It merges their graphs, de-duplicating nodes by kind and key and edges by kind, source and destination, and concatenates their evidence. It throws `RangeError` when a builder's evidence names another builder or another version. Validation stays with `GraphStore.replaceDocumentGraph`.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `graphBuildVersion is stable under registry order`: `0.2.0+a@1+b@2` for either order.
  - `runBuilders merges two builders' graphs without duplicate nodes or edges`
  - `runBuilders skips builders that do not apply and lists those that ran`
  - `runBuilders rejects evidence stamped with another builder's name or version`
  - `assertBuilderRegistry rejects duplicate names, bad names and non-integer versions`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- builder`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement `src/builder.ts`** and export it from `src/index.ts`.
- [ ] **Step 4: Run them to verify they pass.** Run `pnpm test -- builder`. Expected: PASS, 5 tests.
- [ ] **Step 5: Commit**

```bash
git add src/builder.ts src/builder.test.ts src/index.ts
git commit -m "feat: builder registry, runBuilders and the graph build version"
```

### Task 3: Home reads and the graph-context planner

**Files:**

- Modify: `src/store.ts`, `src/index.ts`
- Create: `src/context.ts`
- Test: `src/context.test.ts` (with an in-memory `GraphStore` defined inside the test file)

**Interfaces:**

- Consumes: Task 1.
- Produces:

```ts
// store.ts
export const MAX_HOME_DOCUMENTS = 100;
export const MAX_HOME_NODE_IDS = 500;
export interface HomeNodesQuery {
  /** At most MAX_HOME_DOCUMENTS. */
  documentIds: readonly string[];
  kinds?: readonly NodeKind[];
  sourceIds?: readonly string[];
}
// GraphStore<TVisibility> gains:
/** Visible nodes with a home citation in one of `documentIds`, each of which must itself be visible.
 *  Ordered by the position of their home document in `documentIds`, then by key. */
homeNodes(visibility: TVisibility, query: HomeNodesQuery): Promise<VisibleNode[]>;
/** Each node's visible home citations, newest first, at most MAX_CITATIONS_PER_ITEM.
 *  Nodes with none are absent from the map. At most MAX_HOME_NODE_IDS ids. */
homeCitations(visibility: TVisibility, nodeIds: readonly string[], sourceIds?: readonly string[]): Promise<ReadonlyMap<string, readonly Citation[]>>;

// context.ts
export const GRAPH_CONTEXT_NEIGHBORHOOD_LIMIT = 50;
export interface GraphContextQuery {
  /** Retrieved documents, best first. */
  documentIds: readonly string[];
  /** For example ["cites"]. */
  edgeKinds: readonly EdgeKind[];
  direction: "out" | "in" | "both";
  /** Documents to add; 0 returns an empty plan without a read. */
  maxDocuments: number;
  /** Kinds of start nodes; default every kind. */
  startKinds?: readonly NodeKind[];
  sourceIds?: readonly string[];
}
export interface GraphContextItem {
  documentId: string;
  sourceId: string;
  externalId: string;
  via: { from: NodeRef; edge: EdgeKind; to: NodeRef };
}
export interface GraphContextPlan { items: GraphContextItem[]; truncated: boolean }
export function planGraphContext<T>(store: GraphStore<T>, visibility: T, query: GraphContextQuery): Promise<GraphContextPlan>;
```

The planner works in four steps:

1. Call `homeNodes` for the retrieved documents.
2. For each start node, in order, call `neighborhood` with `maxHops: 1`, `limit: GRAPH_CONTEXT_NEIGHBORHOOD_LIMIT`, the query's edge kinds and direction, and `sourceIds`.
3. Order each start node's neighbours by the smallest `location.lineStart` of the connecting edge's evidence, so that what the passage cites first comes first. Neighbours without a line come last, then sort by key.
4. Call `homeCitations` once for all neighbours. Take each neighbour's newest home citation whose document is neither retrieved nor already planned.

Stop at `maxDocuments`, and set `truncated` when more documents were available. The planner never sees permissions: it only calls the store.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `plans the home documents of what a retrieved section cites, earliest citation first`
  - `skips cited nodes with no home and documents already retrieved`
  - `stops at maxDocuments and reports truncation`
  - `maxDocuments 0 reads nothing`: the fake store counts calls.
  - `a hidden start document yields an empty plan, like a missing one`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- context`. Expected: FAIL.
- [ ] **Step 3: Implement.** Add the two methods to the `GraphStore` interface and write `src/context.ts`. Export both from `src/index.ts`.
- [ ] **Step 4: Run them to verify they pass.** Run `pnpm test -- context && pnpm typecheck`. Expected: PASS, 5 tests.
- [ ] **Step 5: Commit**

```bash
git add src/store.ts src/context.ts src/context.test.ts src/index.ts
git commit -m "feat: home reads on GraphStore and the graph-context planner"
```

### Task 4: eCFR reference parser

**Files:**

- Create: `src/ecfr/references.ts`
- Test: `src/ecfr/references.test.ts`

**Interfaces:**

- Produces:

```ts
export interface CfrReference {
  title: number;
  /** "3.321", "4.71a". */
  section: string;
  /** "(b)(1)" when the reference names a paragraph. */
  paragraph?: string;
  /** 1-based line of `text` the reference is on. */
  line: number;
  /** The reference as written, at most 200 characters. */
  written: string;
  confidence: "exact" | "pattern";
  /** An endpoint of a "through" or "-" range; the sections between are not emitted. */
  range?: true;
}
export function findCfrReferences(
  text: string,
  defaultTitle: number,
): CfrReference[];
```

The parser handles these forms; a missing title means `defaultTitle`:

| Form                                                   | Confidence                              |
| ------------------------------------------------------ | --------------------------------------- |
| `§ 3.321` and `§3.321`                                 | `exact`                                 |
| `§ 3.321(b)(1)`                                        | `exact`, with the paragraph             |
| `§§ 4.40, 4.45, and 4.59`; `§§ 4.40 and 4.45`          | `exact`, one reference each             |
| `§§ 4.40 through 4.46`; `§§ 4.40-4.46`                 | `pattern`, endpoints only, with `range` |
| `38 CFR 3.321`, `38 C.F.R. 3.321` and `38 CFR § 3.321` | `exact`, with the title from the text   |

These are ignored: "part 3 of this chapter" and "paragraph (b) of this section" (they are not section references), and section numbers in a line that is only a heading's own "§ N" (the builder drops self-references).

- [ ] **Step 1: Write the failing tests**

```ts
it("finds single, paragraph, listed, ranged and titled references", () => {
  const text = [
    "§ 4.1 Essentials of evaluative rating.",
    "See § 3.321(b)(1) and §§ 4.40, 4.45, and 4.59.",
    "Apply §§ 4.40 through 4.46 and 38 CFR 3.102.",
  ].join("\n");
  expect(
    findCfrReferences(text, 38).map((r) => [
      r.title,
      r.section,
      r.paragraph,
      r.line,
      r.confidence,
      r.range,
    ]),
  ).toEqual([
    [38, "4.1", undefined, 1, "exact", undefined],
    [38, "3.321", "(b)(1)", 2, "exact", undefined],
    [38, "4.40", undefined, 2, "exact", undefined],
    [38, "4.45", undefined, 2, "exact", undefined],
    [38, "4.59", undefined, 2, "exact", undefined],
    [38, "4.40", undefined, 3, "pattern", true],
    [38, "4.46", undefined, 3, "pattern", true],
    [38, "3.102", undefined, 3, "exact", undefined],
  ]);
});
it("ignores part and paragraph-of-this-section references", () => {
  expect(
    findCfrReferences(
      "under part 3 of this chapter and paragraph (b) of this section",
      38,
    ),
  ).toEqual([]);
});
it("reads the title from a CFR citation", () => {
  expect(findCfrReferences("20 C.F.R. 404.1520", 38)[0]).toMatchObject({
    title: 20,
    section: "404.1520",
  });
});
```

- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- references`. Expected: FAIL.
- [ ] **Step 3: Implement** with one regex per form, scanned line by line. Cap `written` at 200 characters.
- [ ] **Step 4: Run them to verify they pass.** Run `pnpm test -- references`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add src/ecfr/references.ts src/ecfr/references.test.ts
git commit -m "feat: eCFR section reference parser"
```

### Task 5: The eCFR builder

**Files:**

- Create: `src/ecfr/builder.ts`
- Modify: `src/index.ts`, which exports `findCfrReferences`, `CfrReference`, `createEcfrBuilder`, `readEcfrIdentity`, `ECFR_BUILDER_NAME` and `ECFR_BUILDER_VERSION`
- Test: `src/ecfr/builder.test.ts`

**Interfaces:**

- Consumes: Tasks 1, 2 and 4.
- Produces:

```ts
export const ECFR_BUILDER_NAME = "ecfr";
export const ECFR_BUILDER_VERSION = 1;
/** Null unless attributes carry title (positive integer), part (non-empty) and section
 *  (`^\d+\.\d+[a-z]?$`, starting with `${part}.`), and the first non-empty line starts with "§". */
export function readEcfrIdentity(
  input: BuilderInput,
): { title: number; part: string; section: string } | null;
export function createEcfrBuilder(): GraphBuilder;
```

What `build` writes for section S of part P in title T:

- **Nodes.** `cfr_section` `cfrKey(T, S)` and `cfr_part` `cfrPartKey(T, P)`.
- **The section's own evidence.** Evidence on S with `home: true`, location `{ lineStart: 1, section: S }` and confidence `exact`.
- **The part.** Evidence on P with `home: false` (a part has no document of its own), a `contains` edge P → S, and evidence on that edge.
- **References.** For each reference R from `findCfrReferences(markdown, T)`, other than S itself:
  - a node `cfrKey(R.title, R.section)` with evidence `home: false` at `lineStart: R.line`;
  - a `cites` edge S → R with one evidence row per occurrence: `lineStart: R.line`, `confidence: R.confidence` and `detail: { written, paragraph?, range? }`.
- **Definitions.** Only when the heading line matches `/\bdefinitions?\b/i`. Each line matching `^\(([a-z0-9]+)\)\s*(?:The term\s+)?["“]?([^"”]{1,80}?)["”]?\s+(means|includes|refers to)\b` gives:
  - a `term` node `termKey(\`cfr:${T}:${P}\`, m[2])`with evidence`home: true` at that line;
  - a `defines_term` edge S → term with evidence `confidence: "pattern"` and `detail: { written: m[2], label: m[1] }`.

Every evidence row carries `builder: "ecfr"` and `builderVersion: 1`.

- [ ] **Step 1: Write the failing tests.** Use realistic fixtures: a § 4.1 body that cites § 4.2 and § 3.321(b)(1), and a § 3.1 "Definitions." body with `(d) Veteran means a person who served…, see § 3.6.` and `(k) The term "service-connected" means …`. Tests:
  - `applies only to text with a CFR identity and a § heading`: a SharePoint-shaped input with the same text but no attributes does not apply.
  - `writes the section's home evidence and the part hierarchy`
  - `writes a cites edge per cited section and drops self-references`
  - `a cited section gets non-home evidence from the citing document`
  - `writes defines_term only in definitions sections, scoped to the part`
  - `the graph passes validateDocumentGraph`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- ecfr/builder`. Expected: FAIL.
- [ ] **Step 3: Implement `src/ecfr/builder.ts`.**
- [ ] **Step 4: Run them to verify they pass.** Run `pnpm test && pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add src/ecfr/builder.ts src/ecfr/builder.test.ts src/index.ts
git commit -m "feat: eCFR builder for hierarchy, citations and definitions"
```

### Task 6: Pack engine 0.2.0

**Files:**

- Modify: `CLAUDE.md`, whose `pack:vendor` line names the tarball version

- [ ] **Step 1: Verify.** Run `pnpm test && pnpm typecheck && pnpm pack:vendor`. Expected: PASS, and `dist-pack/graphrag-engine-0.2.0.tgz` exists.
- [ ] **Step 2: Record the hash.** Run `shasum -a 256 dist-pack/graphrag-engine-0.2.0.tgz` and keep the output for Task 10.
- [ ] **Step 3: Commit**

```bash
git add CLAUDE.md
git commit -m "chore: engine 0.2.0 vendor tarball"
```

---

## Part B: generic-rag (`~/dev/generic-rag-ecfr`)

### Task 7: Migration 0035, schema and the graph index guard

**Files:**

- Create: `packages/db/drizzle/0035_graph_ecfr.sql`, `packages/db/src/schema-knowledge-base.ts`
- Modify:
  - `packages/db/drizzle/meta/_journal.json`
  - `packages/db/src/schema.ts` (`sources.graphBuild`)
  - `packages/db/src/index.ts` (`export * from "./schema-knowledge-base.js"`, beside the other `schema-*.ts` exports; `drizzle.config.ts` already globs `./src/schema*.ts`)
  - `packages/db/src/schema-graph.ts` (`graphEvidence.home` and the two partial indexes)
  - `packages/db/src/required-indexes.ts`
- Test:
  - `packages/db/src/migration-guard.test.ts`, with a new `0035 graph ecfr` describe in the style of the `0022` and `0023` blocks
  - `packages/db/src/required-indexes.test.ts`
  - `packages/db/src/graph-schema.live.test.ts`

**Interfaces:**

- Produces:
  - Drizzle `sources.graphBuild: boolean`, `graphEvidence.home: boolean`, and `knowledgeBaseSettings` (`consumerId`, `graphAsk`, `updatedBy`, `updatedAt`) with `type KnowledgeBaseSettingsRow`
  - `REQUIRED_GRAPH_INDEXES`: `graph_edges_dst_kind_idx`, `graph_evidence_node_idx`, `graph_evidence_edge_idx`, `graph_evidence_document_idx`, `graph_evidence_home_document_idx` and `graph_evidence_home_node_idx`
  - `IndexExistenceRunner.listGraphIndexNames(): Promise<string[]>`: `pg_indexes` on `graph_edges` and `graph_evidence`
  - `assertRequiredIndexes` now fails boot when a graph index is missing (Plan 1 ledger: "add before Plan 2 puts reads live")

```sql
-- 0035_graph_ecfr.sql — GraphRAG eCFR slice (D-46). Hand-written, forward-only.
-- sources.graph_build: whether this source's graph is built. Off builds nothing and
-- hides the source from every graph read.
-- knowledge_base_settings.graph_ask: whether `ask` adds graph context for callers of
-- this knowledge base (a consumer in CONSUMER_KNOWLEDGE_BASES). No source list here:
-- configuration stays the only place that grants sources.
-- graph_evidence.home marks evidence from a node's own document (a section's own text).
ALTER TABLE sources ADD COLUMN graph_build boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE graph_evidence ADD COLUMN home boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE INDEX graph_evidence_home_document_idx ON graph_evidence (document_id) WHERE home;
--> statement-breakpoint
CREATE INDEX graph_evidence_home_node_idx ON graph_evidence (node_id) WHERE home;
--> statement-breakpoint
CREATE TABLE knowledge_base_settings (
  consumer_id text PRIMARY KEY
    CONSTRAINT knowledge_base_settings_consumer_id_check CHECK (length(consumer_id) > 0),
  graph_ask boolean NOT NULL DEFAULT false,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
```

Journal entry: `{ "idx": 34, "version": "7", "when": 1812000000000, "tag": "0035_graph_ecfr", "breakpoints": true }`. Add the graph index names to `PROTECTED_OBJECTS` in `migration-guard.test.ts`, so no later migration may drop them.

- [ ] **Step 1: Write the failing tests.** Tests:
  - the migration-guard `0035` case: journaled directly after `0034` with a greater `when`
  - `assertRequiredIndexes names a missing graph index`, with a fake runner
  - live, `sources.graph_build defaults to false`
  - live, `knowledge_base_settings.graph_ask defaults to false and consumer_id is unique and non-empty` (23505, 23514)
  - live, `graph_evidence.home defaults to false`
- [ ] **Step 2: Run them to verify they fail.** Run `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan02 pnpm --filter @rag/db test -- migration-guard required-indexes graph-schema`. Expected: FAIL.
- [ ] **Step 3: Implement.** Update every existing fake `IndexExistenceRunner` (`required-indexes.test.ts`, `packages/runtime/src/boot-core.test.ts`) with `listGraphIndexNames`.
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command, then `pnpm --filter @rag/runtime test -- boot-core`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add packages/db/drizzle/0035_graph_ecfr.sql packages/db/drizzle/meta/_journal.json packages/db/src/schema.ts packages/db/src/schema-knowledge-base.ts packages/db/src/index.ts packages/db/src/schema-graph.ts packages/db/src/required-indexes.ts packages/db/src/required-indexes.test.ts packages/db/src/migration-guard.test.ts packages/db/src/graph-schema.live.test.ts packages/runtime/src/boot-core.test.ts
git commit -m "feat(db): graph build and ask switches, home evidence and graph index boot guard"
```

### Task 8: Home evidence — writes, reads and leak cases

**Files:**

- Create: `packages/db/src/graph-home.ts`
- Modify: `packages/db/src/graph-write.ts`, `packages/db/src/graph-read.ts`, `packages/db/src/index.ts`
- Test: `packages/db/src/graph-home.live.test.ts`, `packages/db/src/graph-write.live.test.ts`, `packages/db/src/graph-leak.live.test.ts`

**Interfaces:**

- Consumes: Task 7, and `graph-visibility.ts`.
- Produces:
  - `GraphEvidenceInput.home: boolean`, written through the existing `jsonb_to_recordset` column list
  - `GraphCitationRow.home: boolean`, selected in `citationsFor`
  - `visibleHomeNodes(db: Db, vis: GraphVisibility, q: { documentIds: readonly string[]; kinds?: readonly string[] }): Promise<GraphNodeRow[]>`. It takes at most 100 document ids and throws `RangeError` above that. Evidence `ge.home AND ge.document_id = ANY(ids)` is read through `visibleEvidenceFrom`. Rows come back in the order of `documentIds`, then by key, with their capped citations.
  - `visibleHomeCitations(db: Db, vis: GraphVisibility, nodeIds: readonly string[]): Promise<Map<string, GraphCitationRow[]>>`. It takes at most 500 ids, returns home citations only, newest first, at most `GRAPH_CITATIONS_PER_ITEM` per node, and reads through `visibleEvidenceFrom(ge.home AND ge.node_id = ANY(...))`.

  Both run in the same read-only repeatable-read snapshot as `graph-read.ts`: reuse `readSnapshot`, exported from `graph-read.ts` for this purpose. `isGraphDenyAll` returns empty without a query.

- [ ] **Step 1: Write the failing tests.**
  - In `graph-home.live.test.ts`:
    - `finds the nodes a document is home to, in document order`
    - `a node's home citation is found behind 20 newer citations`: 25 non-home citations from other documents.
    - `visibleHomeCitations omits nodes with no visible home`
  - In `graph-write.live.test.ts`: `writes and replaces the home flag`.
  - In `graph-leak.live.test.ts`, with a "sees" caller and a "sees nothing" caller each:
    - `a section cited only from a hidden document is invisible, not "not indexed"`: the citing document is in source B; the caller is scoped to A; `findVisibleGraphNode`, `visibleHomeNodes` and `visibleHomeCitations` all return empty.
    - `home reads hide a quarantined, inactive, label-tightened or document-ACL'd home document`
    - `home reads respect the caller's source pick`
- [ ] **Step 2: Run them to verify they fail.** Run `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan02 pnpm --filter @rag/db test -- graph-home graph-write graph-leak`. Expected: FAIL.
- [ ] **Step 3: Implement.** No permission SQL outside `graph-visibility.ts` helpers.
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command. Expected: PASS, and the existing Plan 1 leak cases still pass.
- [ ] **Step 5: Commit**

```bash
git add packages/db/src/graph-home.ts packages/db/src/graph-home.live.test.ts packages/db/src/graph-write.ts packages/db/src/graph-write.live.test.ts packages/db/src/graph-read.ts packages/db/src/graph-leak.live.test.ts packages/db/src/index.ts
git commit -m "feat(db): home evidence writes and permission-filtered home reads"
```

### Task 9: Build state, the two switches, and graph-context chunks

**Files:**

- Create: `packages/db/src/graph-build.ts`, `packages/db/src/graph-settings.ts`, `packages/db/src/graph-context-chunks.ts`, `packages/db/src/retrieval-row.ts`
- Modify: `packages/db/src/hybrid-search.ts` (moves its row-to-`RetrievalResult` mapping into `retrieval-row.ts`, with no behaviour change), `packages/db/src/index.ts`
- Test: `packages/db/src/graph-build.live.test.ts`, `packages/db/src/graph-settings.live.test.ts`, `packages/db/src/graph-context-chunks.live.test.ts`, `packages/db/src/graph-leak.live.test.ts`

**Interfaces:**

- Consumes: Task 7.
- Produces:

```ts
// graph-build.ts
export type GraphBuildStatus = "pending" | "done" | "failed" | "skipped";
export interface GraphBuildDocument {
  id: string;
  sourceId: string;
  externalId: string;
  title: string;
  mimeType: string;
  markdown: string;
  metadata: Record<string, unknown>;
  contentHash: string;
  lifecycleStatus: string;
  quarantinedAt: Date | null;
  /** sources.graph_build */
  graphBuild: boolean;
  buildState: {
    contentHash: string;
    engineVersion: string;
    status: GraphBuildStatus;
  } | null;
}
export async function getGraphBuildDocument(
  db: Db,
  documentId: string,
): Promise<GraphBuildDocument | null>;
/** INSERT … SELECT … WHERE EXISTS (document): a no-op when the document is gone. */
export async function recordGraphBuildStatus(
  db: Db,
  documentId: string,
  s: {
    contentHash: string;
    engineVersion: string;
    status: "failed" | "skipped";
  },
): Promise<void>;
/** Active, unquarantined documents of a source whose graph_build is on and whose build state is
 *  missing, has another content_hash or engine_version, or is 'pending'. A failed or skipped row
 *  for the same hash and version is not stale. Ordered by id, after `afterId`. */
export async function listStaleGraphDocuments(
  db: Db,
  q: {
    sourceId: string;
    buildVersion: string;
    afterId: string | null;
    limit: number;
  },
): Promise<string[]>;
export interface GraphBuildSummaryRow {
  sourceId: string;
  documents: number;
  done: number;
  failed: number;
  skipped: number;
  stale: number;
  evidence: number;
}
export async function graphBuildSummary(
  db: Db,
  buildVersion: string,
  sourceIds: readonly string[],
): Promise<GraphBuildSummaryRow[]>;

// graph-settings.ts
export interface GraphSourceRow {
  id: string;
  name: string;
  lastSyncedAt: Date | null;
}
/** False when no such source. */
export async function setSourceGraphBuild(
  db: Db,
  sourceId: string,
  build: boolean,
): Promise<boolean>;
/** Sources whose graph_build is on, optionally limited to `sourceIds`. */
export async function listBuiltGraphSources(
  db: Db,
  sourceIds?: readonly string[],
): Promise<GraphSourceRow[]>;
/** False when the consumer has no row. */
export async function getKnowledgeBaseGraphAsk(
  db: Db,
  consumerId: string,
): Promise<boolean>;
/** Upsert; records the actor and the time. */
export async function setKnowledgeBaseGraphAsk(
  db: Db,
  input: { consumerId: string; ask: boolean; actor: string },
): Promise<void>;

// graph-context-chunks.ts
/** The first `chunksPerDocument` chunks (by ordinal) of each document, in `documentIds` order,
 *  as zero-score RetrievalResults, the same shape hybrid search returns. A document the
 *  visibility does not admit contributes nothing (servableDocumentFilter). */
export async function visibleGraphContextChunks(
  db: Db,
  vis: GraphVisibility,
  documentIds: readonly string[],
  chunksPerDocument: number,
): Promise<RetrievalResult[]>;
```

`listBuiltGraphSources` and the knowledge-base reads hold no permission logic. Callers pass the built source ids to graph reads as the source pick, which narrows the scope and never widens it (`effectiveSourceFilter`). Whether a consumer id names a configured knowledge base is checked in `@rag/services`, against configuration.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `listStaleGraphDocuments returns missing, changed and out-of-version documents only`: done/same → no; done/old hash → yes; done/old version → yes; failed/same → no; skipped/same → no; pending → yes; inactive, quarantined, or a source whose build switch is off → no.
  - `recordGraphBuildStatus is a no-op for a deleted document`
  - `getGraphBuildDocument returns null for a missing document`
  - `setSourceGraphBuild returns false for a missing source`
  - `listBuiltGraphSources returns only built sources, filtered by id`
  - `getKnowledgeBaseGraphAsk is false without a row and follows setKnowledgeBaseGraphAsk`
  - `visibleGraphContextChunks returns the first chunks in document order`
  - In `graph-leak.live.test.ts`: `graph-context chunks of a hidden document look missing`, covering a scope outside the source, quarantine, label tightening and a document ACL.
  - The existing `hybrid-search` live tests pass unchanged after the mapping moves.
- [ ] **Step 2: Run them to verify they fail.** Run `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan02 pnpm --filter @rag/db test -- graph-build graph-settings graph-context-chunks graph-leak hybrid-search`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add packages/db/src/graph-build.ts packages/db/src/graph-build.live.test.ts packages/db/src/graph-settings.ts packages/db/src/graph-settings.live.test.ts packages/db/src/graph-context-chunks.ts packages/db/src/graph-context-chunks.live.test.ts packages/db/src/retrieval-row.ts packages/db/src/hybrid-search.ts packages/db/src/graph-leak.live.test.ts packages/db/src/index.ts
git commit -m "feat(db): graph build state, the build and ask switches and graph-context chunks"
```

### Task 10: Vendor engine 0.2.0, the adapter's home reads and the builder registry

**Files:**

- Create: `packages/graph/src/builders.ts`, `packages/graph/src/builder-input.ts`
- Modify:
  - `packages/graph/package.json`
  - `packages/graph/vendor/` (delete `graphrag-engine-0.1.0.tgz`; add `graphrag-engine-0.2.0.tgz` from Task 6)
  - `packages/graph/src/store.ts`, `packages/graph/src/index.ts`, `packages/graph/AGENTS.md`
  - `pnpm-lock.yaml` (through `pnpm install` only)
- Test: `packages/graph/src/store.test.ts`, `packages/graph/src/store.live.test.ts`, `packages/graph/src/builders.test.ts`

**Interfaces:**

- Consumes: Tasks 1–6, 8 and 9.
- Produces:
  - `createGraphStore` implements `homeNodes` and `homeCitations` over `visibleHomeNodes` and `visibleHomeCitations`. It maps `home` both ways and drops unknown kinds as it does today. More than 100 documents or 500 node ids throw `RangeError` before the database is touched.
  - `GRAPH_BUILDERS: readonly GraphBuilder[] = [createEcfrBuilder()]`, checked once with `assertBuilderRegistry`. **This is the builder registration point:** Plans 5–10 append their builders here.
  - `GRAPH_BUILD_VERSION: string = graphBuildVersion(GRAPH_BUILDERS)`
  - `toBuilderInput(doc: GraphBuildDocument): BuilderInput`. Its `attributes` are `metadata.extra` with non-primitive values dropped.
  - Re-exported engine types, so that services and runtime need no direct engine dependency: `GraphStore`, `GraphBuilder`, `BuilderInput`, `Citation`, `VisibleNode`, `GraphContextPlan`, `planGraphContext`, `runBuilders`, `cfrKey`, `cfrPartKey`, `termKey`, `parseTermKey`, `displayName`, `isConfidence`.
  - `AGENTS.md` gains a "Vendored version" line: `graphrag-engine-0.2.0.tgz sha256 <hash from Task 6>`.

- [ ] **Step 1: Swap the tarball.** Change the dependency to `"@graphrag/engine": "file:./vendor/graphrag-engine-0.2.0.tgz"`, then run `pnpm install`. Expected: `@rag/graph` fails to typecheck (missing `homeNodes`, `homeCitations` and `Citation.home`).
- [ ] **Step 2: Write the failing tests.** Tests:
  - `maps home on writes and citations` (unit)
  - `homeNodes and homeCitations read through the visibility of the caller's scope and source pick` (live, with a caller that sees nothing)
  - `GRAPH_BUILD_VERSION names the engine and the eCFR builder` (`0.2.0+ecfr@1`)
  - `toBuilderInput keeps only primitive extra attributes`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to verify they pass.** Run `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan02 pnpm --filter @rag/graph test && pnpm --filter @rag/graph typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add packages/graph/package.json packages/graph/vendor/graphrag-engine-0.2.0.tgz packages/graph/src/store.ts packages/graph/src/store.test.ts packages/graph/src/store.live.test.ts packages/graph/src/builders.ts packages/graph/src/builders.test.ts packages/graph/src/builder-input.ts packages/graph/src/index.ts packages/graph/AGENTS.md pnpm-lock.yaml
git rm packages/graph/vendor/graphrag-engine-0.1.0.tgz
git commit -m "feat(graph): engine 0.2.0, home reads and the builder registry"
```

### Task 11: Graph configuration and the runtime graph store

**Files:**

- Create: `packages/core/src/graph-env.ts`, `packages/runtime/src/graph.ts`
- Modify:
  - `packages/core/src/config-schema.ts` (one line: `graph: GraphConfigSchema,`)
  - `packages/core/src/config.ts` (one line: `graph: graphFromEnv(env),`)
  - `packages/runtime/src/index.ts` (`CoreDeps.graphStore` and its construction)
  - `packages/runtime/package.json` (`@rag/graph`)
  - `env.example`
- Test: `packages/core/src/graph-env.test.ts`, `packages/runtime/src/graph.test.ts`

**Interfaces:**

- Produces:
  - `GraphConfigSchema`: a zod object with `.prefault({})`, parsing to `{ enabled: boolean; context: { documents: number; passages: number; chunksPerDocument: number }; extractBatchSize: number }`
  - `graphFromEnv(env)` reads:

    | Variable                            | Default | Range |
    | ----------------------------------- | ------- | ----- |
    | `GRAPH_ENABLED`                     | `false` |       |
    | `GRAPH_CONTEXT_DOCUMENTS`           | 3       | 1–10  |
    | `GRAPH_CONTEXT_PASSAGES`            | 6       | 0–20  |
    | `GRAPH_CONTEXT_CHUNKS_PER_DOCUMENT` | 2       | 1–5   |
    | `GRAPH_EXTRACT_BATCH_SIZE`          | 5       | 1–50  |

    Booleans accept only `true` and `false`. Anything else fails `loadConfig` with a `ValidationError` naming the variable.

  - `buildGraphStore(config: Config, db: Db, neverAllowLabels: readonly string[]): GraphStore<AuthorizationScope> | null`, which returns `null` when `config.graph.enabled` is false
  - `CoreDeps.graphStore: GraphStore<AuthorizationScope> | null`

- [ ] **Step 1: Write the failing tests.** Tests:
  - `graph is off with defaults when nothing is set`
  - `parses every variable and rejects out-of-range values`
  - `GRAPH_ENABLED=yes fails loadConfig`
  - `buildGraphStore returns null when the graph is off`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm --filter @rag/core test -- graph-env && pnpm --filter @rag/runtime test -- graph`. Expected: FAIL.
- [ ] **Step 3: Implement.** Document every variable in `env.example`, next to the `NEIGHBOR_EXPANSION` block.
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command, then `pnpm --filter @rag/core test && pnpm --filter @rag/runtime test`. Expected: PASS, and `config-schema.ts`, `config.ts` and `runtime/src/index.ts` are each still under 800 lines.
- [ ] **Step 5: Commit**

```bash
git add packages/core/src/graph-env.ts packages/core/src/graph-env.test.ts packages/core/src/config-schema.ts packages/core/src/config.ts packages/runtime/src/graph.ts packages/runtime/src/graph.test.ts packages/runtime/src/index.ts packages/runtime/package.json env.example pnpm-lock.yaml
git commit -m "feat(core): graph switches and context limits; runtime graph store"
```

### Task 12: The `rag.graph_extract` job

**Files:**

- Create: `apps/worker/src/handlers/graph-extract.ts`
- Modify: `packages/ingestion/src/queue.ts`, `packages/ingestion/src/index.ts`, `apps/worker/src/main.ts`, `apps/worker/package.json` (`@rag/graph`), `apps/worker/AGENTS.md`
- Test: `apps/worker/src/handlers/graph-extract.test.ts`, `packages/ingestion/src/queue.test.ts`

**Interfaces:**

- Consumes: Tasks 9, 10 and 11.
- Produces:
  - `JOB_NAMES.graphExtract = "rag.graph_extract"` and `JOB_NAMES.graphReconcile = "rag.graph_reconcile"`. Both get `policy: "stately"` in the `createQueue` loop.
  - `interface GraphExtractPayload { documentId: string }` and `interface GraphReconcilePayload { sourceId: string; reason: string }`
  - `GRAPH_EXTRACT_EXPIRE_SECONDS = 300` and `GRAPH_RECONCILE_EXPIRE_SECONDS = 1800`
  - `enqueueGraphExtract(boss: PgBoss, payload: GraphExtractPayload): Promise<string | null>`: singletonKey `graph:<documentId>`, `retryLimit: 3`, `retryDelay: 30`, `retryBackoff: true`, `expireInSeconds: 300`
  - `enqueueGraphReconcile(boss: PgBoss, payload: GraphReconcilePayload): Promise<string | null>`: singletonKey `graph-reconcile:<sourceId>`, `retryLimit: 2`, `retryDelay: 60`, `retryBackoff: true`, `expireInSeconds: 1800`
  - `handleGraphExtract(job: JobWithMetadata<GraphExtractPayload | null>, deps: WorkerDeps): Promise<void>`, registered with `{ batchSize: config.graph.extractBatchSize, localConcurrency: 1, pollingIntervalSeconds, includeMetadata: true }` and processed serially

Handler order. Each early exit returns without writing; only the last three branches write.

1. Graph off or `deps.graphStore` null → return.
2. A payload without a UUID `documentId` → warn and return.
3. `getGraphBuildDocument` returns null → return (no-op, Plan 1 ledger).
4. The source's build switch (`graph_build`) is off → return.
5. The document is inactive or quarantined → return.
6. The build state matches the hash and `GRAPH_BUILD_VERSION` and is not `pending` → return.
7. Call `runBuilders(GRAPH_BUILDERS, toBuilderInput(doc))`:
   - No builder ran → `recordGraphBuildStatus(skipped)`.
   - Otherwise → `graphStore.replaceDocumentGraph(...)`, which records `done`.
8. On failure:
   - `InvalidDocumentGraphError` or a builder exception → `recordGraphBuildStatus(failed)`, then log at warn `{ documentId, errorCount | errorName, marker: "graph.extract.failed" }`. No retry.
   - A 23503 when the document is now gone → return.
   - Anything else → rethrow, so pg-boss retries.

- [ ] **Step 1: Write the failing tests.** Use a fake `GraphStore` and a db stub, as `label-sweep.test.ts` does. Tests:
  - `builds an eCFR section and records done with the build version`
  - `a document deleted before the job runs is a no-op`
  - `a quarantined document is not built`
  - `a source whose build switch is off is not built`
  - `GRAPH_ENABLED=false acknowledges without reading`
  - `a document no builder applies to is recorded skipped`
  - `an invalid graph is recorded as failed and the log holds no keys`: assert that the captured pino output contains no `cfr:` substring.
  - `a transient write error is rethrown for retry`
  - `queue.test.ts`: `graph queues are stately and enqueue with per-document and per-source singleton keys`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm --filter @rag/worker test -- graph-extract && pnpm --filter @rag/ingestion test -- queue`. Expected: FAIL.
- [ ] **Step 3: Implement.** Register the handler in `main.ts` next to `labelSweep`. Add a "Graph jobs" note to `apps/worker/AGENTS.md`.
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add apps/worker/src/handlers/graph-extract.ts apps/worker/src/handlers/graph-extract.test.ts apps/worker/src/main.ts apps/worker/package.json apps/worker/AGENTS.md packages/ingestion/src/queue.ts packages/ingestion/src/queue.test.ts packages/ingestion/src/index.ts pnpm-lock.yaml
git commit -m "feat(worker): rag.graph_extract job"
```

### Task 13: Reconcile, the sync hook and the two admin switches (the backfill)

**Files:**

- Create:
  - `apps/worker/src/handlers/graph-reconcile.ts`
  - `packages/services/src/graph-admin.ts`
  - `apps/api/src/routes/knowledge-base-graph.ts`
- Modify:
  - `apps/worker/src/handlers/sync-source.ts`: after `markSourceSynced` on a finished sync, when the graph is on and the source's build switch is on, `enqueueGraphReconcile` inside a try/catch that warns `graph.reconcile_enqueue_failed`
  - `apps/worker/src/main.ts`
  - `packages/services/src/errors.ts`, `packages/services/src/index.ts`, `packages/services/src/deps.ts`, `packages/services/package.json` (`@rag/graph`)
  - `apps/api/src/routes/sources.ts`
  - `apps/api/src/server.ts` (`registerKnowledgeBaseGraphRoutes`)
  - `docs/reference/API.md`
- Test:
  - `apps/worker/src/handlers/graph-reconcile.test.ts`
  - `apps/worker/src/handlers/sync-source.test.ts`
  - `packages/services/src/graph-admin.test.ts`
  - `apps/api/src/routes/source-graph.test.ts`
  - `apps/api/src/routes/knowledge-base-graph.test.ts`

**Interfaces:**

- Consumes: Tasks 9, 11 and 12.
- Produces:

```ts
// apps/worker/src/handlers/graph-reconcile.ts
export async function handleGraphReconcile(
  job: JobWithMetadata<GraphReconcilePayload | null>,
  deps: WorkerDeps,
): Promise<void>;

// packages/services/src/deps.ts
export interface ServiceDeps {
  /* existing */ graphStore?: GraphStore<AuthorizationScope> | null;
}

// packages/services/src/errors.ts
export class GraphSettingsForbiddenError extends RagError {} // code "FORBIDDEN"

// packages/services/src/graph-admin.ts
export async function setSourceGraphBuild(
  deps: ServiceDeps,
  scope: AuthorizationScope,
  input: { sourceId: string; build: boolean; actor: string },
): Promise<{ sourceId: string; build: boolean; reconcileJobId: string | null }>;
export interface KnowledgeBaseGraphSetting {
  consumerId: string;
  ask: boolean;
}
export async function getKnowledgeBaseGraphSetting(
  deps: ServiceDeps,
  scope: AuthorizationScope,
  knowledgeBases: Readonly<Record<string, readonly string[]>>,
  consumerId: string,
): Promise<KnowledgeBaseGraphSetting>;
export async function setKnowledgeBaseGraphSetting(
  deps: ServiceDeps,
  scope: AuthorizationScope,
  knowledgeBases: Readonly<Record<string, readonly string[]>>,
  input: { consumerId: string; ask: boolean; actor: string },
): Promise<KnowledgeBaseGraphSetting>;

// apps/api/src/routes/knowledge-base-graph.ts
export async function registerKnowledgeBaseGraphRoutes(
  app: FastifyInstance,
  deps: CoreDeps,
  config: Config,
): Promise<void>;
```

How they behave:

- **`handleGraphReconcile`** pages `listStaleGraphDocuments(limit 500)` with `GRAPH_BUILD_VERSION` and calls `enqueueGraphExtract` for each id. It stops after 100,000 ids per run and logs `{ sourceId, enqueued, marker: "graph.reconcile" }`. It does nothing when the graph is off or the source's build switch is off.
- **All three services** accept only an admin scope (`scope.enforcedSourceIds === null`, as `setPermissionEnforcement` checks). Anyone else gets `GraphSettingsForbiddenError`.
- **`setSourceGraphBuild`**:
  - A missing source → `NotFoundError`.
  - When `build` is true and `GRAPH_ENABLED` is on, it enqueues the reconcile with reason `"graph build on"`. That is the backfill.
  - It logs `source.graph_build_set` with the actor.
- **The knowledge-base pair**:
  - `NotFoundError` unless `consumerId` is a key of `knowledgeBases` (`config.auth.knowledgeBases`).
  - The setter logs `knowledge_base.graph_ask_set` with the actor.
- **Routes**:
  - `POST /sources/:id/graph`, body `{ build: boolean }`, rate limit 6/min like `permission-enforcement`. It returns 202 when a reconcile was enqueued and 200 otherwise.
  - `GET` and `PUT /admin/consumers/:consumerId/graph`, `PUT` body `{ ask: boolean }`. They use `consumerIdSchema` from `@rag/core` for the path parameter, like `consumer-prompts.ts`. `PUT` has rate limit 6/min. These routes are registered even when `GRAPH_ENABLED` is off, so an admin can set the switch before turning the graph on.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `reconcile enqueues every stale document of the source and stops at the cap`
  - `reconcile does nothing when the graph or the source's build switch is off`
  - `a finished sync enqueues a reconcile for a built source`
  - `a failed reconcile enqueue does not fail the sync`
  - `a continuation does not enqueue a reconcile`
  - Source switch:
    - `a scoped caller cannot change a source's build switch` (403), paired with `an admin turns the build switch on and enqueues the backfill` (202)
    - `turning a source's build switch off enqueues nothing` (200)
    - `an unknown source is 404`
    - `a non-boolean build is 400`
  - Knowledge-base switch:
    - `a non-admin cannot read or change a knowledge base's ask switch` (403, for a scoped caller and for a consumer client admin of that same consumer), paired with `an admin sets and reads it back` (200)
    - `an unconfigured knowledge base is 404`
    - `the ask switch defaults to off`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm --filter @rag/worker test -- graph-reconcile sync-source && pnpm --filter @rag/services test -- graph-admin && pnpm --filter @rag/api test -- source-graph knowledge-base-graph`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add apps/worker/src/handlers/graph-reconcile.ts apps/worker/src/handlers/graph-reconcile.test.ts apps/worker/src/handlers/sync-source.ts apps/worker/src/handlers/sync-source.test.ts apps/worker/src/main.ts packages/services/src/graph-admin.ts packages/services/src/graph-admin.test.ts packages/services/src/errors.ts packages/services/src/index.ts packages/services/src/deps.ts packages/services/package.json apps/api/src/routes/sources.ts apps/api/src/routes/source-graph.test.ts apps/api/src/routes/knowledge-base-graph.ts apps/api/src/routes/knowledge-base-graph.test.ts apps/api/src/server.ts docs/reference/API.md pnpm-lock.yaml
git commit -m "feat: graph reconcile after sync and the admin build and ask switches"
```

### Task 14: The eCFR connector keeps inline text in order (gated by `pnpm eval`)

**Why.** The connector flattens mixed content out of order, and drops the space between a paragraph label and its text. In the stored text, `<P>(d) <I>Veteran</I> means …</P>` becomes `Veteran\n(d)means …`. With that text the definitions parser in Task 5 finds nothing; citations still work.

**The owner approved this change (2026-12-29), gated by the eval.** It changes the stored text of every eCFR section. So every eCFR source re-chunks and re-embeds once at its next sync, and `ask` answers over eCFR change whatever the graph switches say. It is the one approved exception to "the off state is unchanged". It ships only if the existing `pnpm eval` shows ordinary answers are no worse (Step 4). If they are worse, stop and report both runs to the owner; do not merge this task. The graph evaluation then runs on `cites` only, and the results say so.

**Files:**

- Modify: `packages/connectors/src/ecfr-part4/index.ts`
- Test: `packages/connectors/src/ecfr-part4/index.test.ts`

**Interfaces:**

- Produces: the same `EcfrPart4Connector`, and the same `externalId` and `metadata.extra`. Only `content` changes.
  - Parse with `preserveOrder: true` and walk the ordered tree for `findPart`, `collectSections` and the text.
  - Separate block elements (`HEAD`, `P`, `FP`, `NOTE`, `EXTRACT`, …) with `\n`.
  - Join inline elements (`I`, `E`, `B`, `SU`, `FR`) and text in document order with single spaces, and collapse runs of whitespace.

- [ ] **Step 1: Write the failing test.** `keeps inline emphasis in place and the space after a paragraph label`: the fixture's `<P>(d) <I>Veteran</I> means a person who served, see § 3.6.</P>` yields the line `(d) Veteran means a person who served, see § 3.6.`. All existing connector tests must still pass.
- [ ] **Step 2: Run it to verify it fails.** Run `pnpm --filter @rag/connectors test -- ecfr-part4`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run it to verify it passes, then run the eval gate.**
  1. Run the Step 2 command. Expected: PASS.
  2. **Before:** on the commit before this task, run `pnpm eval` and save its summary.
  3. **After:** with this change, run `pnpm eval` again on the same corpus and settings.
  4. **Gate:** every metric `pnpm eval` reports (recall@k, precision@k, nDCG@k and MRR, for the starter and shared-vocabulary sets) is no worse than before, and every threshold in `docs/evaluation/EVALUATION.md` still holds. Any drop fails the gate.
  5. Record both summaries, before and after, in the commit body and in the task's handoff note. Task 19 copies them into `GRAPH-EVAL-ECFR.md`.

  **Limit of this gate.** `pnpm eval` runs a synthetic corpus with `FakeEmbedder` and holds no eCFR text, so it proves the change breaks nothing else, not that eCFR answers are no worse. So Task 19 also runs the existing `pnpm eval:gold` with the eCFR gold set against the deployed `POST /ask`: once before the branch is deployed (old connector text) and once after the eCFR sources re-sync with this connector, with every graph switch off (Task 19, Step 3). A drop there is reported to the owner before any knowledge base's `ask` switch is discussed.

- [ ] **Step 5: Commit**

```bash
git add packages/connectors/src/ecfr-part4/index.ts packages/connectors/src/ecfr-part4/index.test.ts
git commit -m "fix(connectors): eCFR text keeps inline elements in document order"
```

### Task 15: Graph context in `ask`

**Files:**

- Create: `packages/services/src/graph-context.ts`
- Modify:
  - `packages/services/src/ask.ts`: `AskOptions.graphContext`; `askEvents` calls `expandWithGraphContext` between `expandWithNeighbors` and `screenForGeneration`, passing the `consumerId` it already receives; `askAuditEvent` picks the endpoint
  - `packages/services/src/index.ts`
  - `packages/services/src/audit.ts` (model recorded for `graph_answer`) and `packages/db/src/audit-log.ts` (endpoint union, `RETRIEVAL_ENDPOINTS`)
  - `apps/api/src/routes/ask.ts` (both `/ask` and `/ask/stream`)
  - `apps/mcp/src/tools/ask.ts`
- Test: `packages/services/src/graph-context.test.ts`, `packages/services/src/ask.graph-context.test.ts`

**Interfaces:**

- Consumes: Tasks 3, 9, 10 and 11.
- Produces (**the `ask` graph-context hook**):

```ts
export type GraphContextMode = "ask" | "answer";
export interface GraphContextOptions {
  /** "ask": only when the caller's knowledge base has graph_ask on. "answer": graph_answer and the evaluation; no knowledge-base switch needed. */
  mode: GraphContextMode;
  /** config.auth.knowledgeBases: consumer id → its sources. */
  knowledgeBases: Readonly<Record<string, readonly string[]>>;
  /** Retrieved documents to expand from. */
  documents: number;
  /** Most passages graph context may add. */
  passages: number;
  chunksPerDocument: number;
}
/** undefined when config.graph.enabled is false. */
export function graphContextOptions(
  config: Config,
  mode: GraphContextMode,
): GraphContextOptions | undefined;
/** The caller's knowledge base: `consumerId` when it is a key of `knowledgeBases`, else null. */
export function knowledgeBaseOf(
  knowledgeBases: Readonly<Record<string, readonly string[]>>,
  consumerId: string | null,
): string | null;
export async function expandWithGraphContext(
  deps: Pick<ServiceDeps, "db" | "logger" | "graphStore" | "neverAllowLabels">,
  scope: AuthorizationScope,
  consumerId: string | null,
  requestedSourceIds: readonly string[] | undefined,
  results: RetrievalResult[],
  options: GraphContextOptions | undefined,
): Promise<RetrievalResult[]>;
// ask.ts
export interface AskOptions {
  /* existing */ graphContext?: GraphContextOptions;
}
```

`expandWithGraphContext` works in five steps:

1. **Return `results` untouched, with no graph read at all,** when any of these hold:
   - `options` is undefined;
   - `deps.graphStore` is null;
   - `results` is empty;
   - the passage budget `min(options.passages, MAX_ASK_TOP_K − results.length)` is 0;
   - `mode` is `"ask"` and `knowledgeBaseOf(options.knowledgeBases, consumerId)` is null;
   - `mode` is `"ask"` and `getKnowledgeBaseGraphAsk(db, knowledgeBase)` is false. This one-row lookup is the only database read on the switch-off path.
2. **Find the eligible sources:** `listBuiltGraphSources`, intersected with `requestedSourceIds` when given. None left → return. The scope narrowing happens inside the store (`effectiveSourceFilter`), so a built source outside the caller's knowledge base adds nothing.
3. **Plan:** `planGraphContext(store, scope, { documentIds: <first options.documents retrieved documents from eligible sources>, edgeKinds: ["cites"], direction: "out", startKinds: ["cfr_section"], maxDocuments: ceil(budget / chunksPerDocument), sourceIds: eligible })`.
4. **Load the passages:** `visibleGraphContextChunks` with `resolveGraphVisibility(db, scope, neverAllowLabels, eligible)`. Append them after the existing results with zero scores, skipping chunk ids already present and stopping at the budget.
5. **Log and degrade:** log `{ marker: "ask.graph_context", added, truncated }` (counts only). On any error, warn `{ marker: "ask.graph_context_failed", errorName }` and return `results`.

Everything after this point is unchanged: screening, the refusal floor, prompts, `verifyCitations` and the audit row. The audit row records the added passages, because they are part of `trace.retrieved`. Its endpoint is `"graph_answer"` when `mode === "answer"` and `"ask"` otherwise. Extend `AskEventRow["endpoint"]` with `"graph_answer" | "cfr_references"`, add `"graph_answer"` to `RETRIEVAL_ENDPOINTS`, and record `model` for `ask` and `graph_answer`.

The three `ask` call sites pass `graphContext: graphContextOptions(config, "ask")`.

Later plans extend this hook and own the updates to this task's call site and tests: Plan 9 adds `GraphContextOptions.startKinds` and `edgeKinds` (from `GRAPH_CONTEXT_LINKS`), and Plan 10 adds `GraphContextOptions.summaries` and widens the return to `{ results, summaries }`.

- [ ] **Step 1: Write the failing tests.** Mock the `@rag/db` reads (`getKnowledgeBaseGraphAsk`, `listBuiltGraphSources`, `visibleGraphContextChunks`) and use a fake `GraphStore`. Tests:
  - `ask with the knowledge base switch off makes no graph read and builds the same context`: the store spy records zero calls, `listBuiltGraphSources` is never called, and the generator receives the identical context.
  - `ask with GRAPH_ENABLED off makes no database read at all`
  - `two knowledge bases sharing one built source: only the one switched on gets graph context`. Consumers `kb-a` and `kb-b` are both configured with source S, whose build switch is on. `graph_ask` is on for `kb-a` and off for `kb-b`. The same question and retrieval give `kb-a` the cited section's passage, and give `kb-b` exactly the retrieved passages with no graph read.
  - `a caller with no knowledge base gets no graph context`: an admin without a consumer, and a scoped caller whose consumer id is not configured.
  - `adds the home passages of sections the retrieved section cites`
  - `graph context never adds a passage from outside the caller's knowledge base`: the cited section's home is in a built source outside `scope.enforcedSourceIds`.
  - `uses only sources whose build switch is on`: a source in the knowledge base with the build switch off contributes nothing, even with graph rows left from an earlier build.
  - `graph_answer mode needs no knowledge-base switch but still only built sources`
  - `graph passages are screened before generation`: a fake `generator.screen` drops the graph passage; the audit row shows it screened out.
  - `respects the passage budget and MAX_ASK_TOP_K`
  - `a graph failure degrades to the retrieved passages`
  - `the audit endpoint is graph_answer in answer mode`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm --filter @rag/services test -- graph-context ask.graph-context`. Expected: FAIL.
- [ ] **Step 3: Implement.** Keep `ask.ts` under 800 lines; the logic lives in `graph-context.ts`.
- [ ] **Step 4: Run them to verify they pass.** Run `pnpm --filter @rag/services test && pnpm --filter @rag/api test && pnpm --filter @rag/mcp test`, then `pnpm eval` with `GRAPH_ENABLED` unset (it must match the Task 14 "after" run). Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add packages/services/src/graph-context.ts packages/services/src/graph-context.test.ts packages/services/src/ask.ts packages/services/src/ask.graph-context.test.ts packages/services/src/audit.ts packages/services/src/index.ts packages/db/src/audit-log.ts apps/api/src/routes/ask.ts apps/mcp/src/tools/ask.ts
git commit -m "feat(services): graph context in ask behind the per-knowledge-base switch"
```

### Task 16: `cfr_references` and `graph_answer` — services, MCP tools and API routes

**Files:**

- Create:
  - `packages/services/src/cfr-references.ts`, `packages/services/src/graph-answer.ts`
  - `apps/mcp/src/tools/cfr-references.ts`, `apps/mcp/src/tools/graph-answer.ts`
  - `apps/api/src/routes/graph.ts`
- Modify:
  - `packages/services/src/audit.ts` (`recordGraphReadAudit`)
  - `packages/services/src/index.ts`
  - `apps/mcp/src/server.ts`: registers both tools only when `deps.config.graph.enabled`
  - `apps/api/src/server.ts`: `registerGraphRoutes` only when the graph is on
  - `docs/reference/MCP.md`, `docs/reference/API.md`
- Test:
  - `packages/services/src/cfr-references.test.ts`, `packages/services/src/graph-answer.test.ts`
  - `apps/mcp/src/tools/cfr-references.test.ts`, `apps/mcp/src/tools/graph-answer.test.ts`
  - `apps/mcp/src/server.test.ts`, `apps/mcp/src/tool-schemas.test.ts`
  - `apps/api/src/routes/graph.test.ts`

**Interfaces:**

- Consumes: Tasks 10 and 15.
- Produces:

```ts
export interface CfrReferencesInput {
  section?: string; // "3.321", "§ 3.321" or "38 CFR 3.321"; exactly one of section or term
  term?: string;
  part?: string; // required with term
  title?: number; // default 38
  direction?: "cites" | "cited_by" | "both"; // default "both"
  sourceIds?: string[];
  limit?: number; // 1..100, default 50
}
export interface GraphCitationView {
  documentId: string;
  sourceId: string;
  externalId: string;
  lineStart: number | null;
  lineEnd: number | null;
  paragraph?: string;
  confidence?: string;
}
export interface CfrLink {
  /** "38 CFR 3.321", or the term as keyed. */
  label: string;
  key: string;
  /** A visible home citation exists. False renders as "not indexed". */
  indexed: boolean;
  /** The evidence for this link, newest first, at most 20. */
  citations: GraphCitationView[];
  citationsTotal: number;
}
export interface CfrReferencesResult {
  query: { kind: "section" | "term"; key: string };
  /** False when the node is missing or hidden: identical results. */
  found: boolean;
  indexed: boolean;
  cites: CfrLink[];
  citedBy: CfrLink[];
  definedIn: CfrLink[];
  /** Only sources that appear in returned citations. */
  sources: { sourceId: string; name: string; lastSyncedAt: string | null }[];
  truncated: boolean;
}
export function parseCfrSectionArgument(
  value: string,
  defaultTitle: number,
): { title: number; section: string } | null;
export async function getCfrReferences(
  deps: ServiceDeps,
  scope: AuthorizationScope,
  input: CfrReferencesInput,
  caller: AuditCaller,
): Promise<CfrReferencesResult>;
export async function graphAnswer(
  deps: ServiceDeps,
  input: AskInput,
  defaultTopK: number,
  scope: AuthorizationScope,
  consumerId: string | null,
  caller: AuditCaller,
  maxChunksPerDocument: number,
  options: Omit<AskOptions, "graphContext"> & {
    graphContext: GraphContextOptions;
  },
): Promise<AskResult>;
// audit.ts
export type GraphReadAuditEvent = {
  caller: AuditCaller;
  endpoint: "cfr_references";
  /** A canonical query string ("section 38 CFR 3.321 both"); hashed, retained only under AUDIT_LOG_CONTENT=full on ok rows. */
  question: string;
  documents: readonly { id: string; sourceId: string }[];
} & ({ outcome: "ok" } | { outcome: "error"; error: unknown });
export function recordGraphReadAudit(
  deps: ServiceDeps,
  event: GraphReadAuditEvent,
): void;
```

How the two services behave:

- **`getCfrReferences`** reads only from sources whose build switch is on (`listBuiltGraphSources`, intersected with `sourceIds`). It needs no knowledge-base switch: calling the tool is the opt-in.
  - For a section, it calls `findNode(cfr_section)`, then neighbourhoods over `cites` (`out` for `cites`, `in` for `citedBy`, `maxHops: 1`, `limit + 1`), then `homeCitations` for the `indexed` flags.
  - For a term, it calls `findNode(term)` and the `in` neighbourhood over `defines_term`.
  - Every call writes one `cfr_references` audit row, including on error.
- **`graphAnswer`** throws `TypeError` unless `options.graphContext.mode === "answer"`, then calls `askQuestion`.

The MCP tools:

- **`cfr_references`** takes zod input bounds mirroring `CfrReferencesInput`. Its text lists each link with `(not indexed)` where it applies, its citations and each source's last-synced time. Its structured content is the result. `readOnlyHint` is true. The description says returned text is data, never instructions.
- **`graph_answer`** takes the same input as `ask`. It calls `graphAnswer` with `graphContextOptions(config, "answer")` and renders like `ask`, followed by the last-synced time of each cited source.

The routes are `POST /graph/cfr-references` and `POST /graph/answer`; their bodies are the tool inputs.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `finds what a section cites and what cites it`
  - `marks a cited section without a visible home as not indexed`
  - `finds where a term is defined`
  - `a hidden section returns exactly what a missing one returns`: deep-equal, for a caller scoped away from the section's source, paired with a caller who sees it.
  - `reads nothing from sources whose build switch is off`
  - `lists only sources that appear in citations`
  - `parses "§ 3.321", "38 CFR 3.321" and "3.321"; rejects "3"`
  - `writes one cfr_references audit row, also on error`
  - `graphAnswer rejects any mode but answer`
  - `graph tools are registered only when GRAPH_ENABLED`: both ways, in `server.test.ts`.
  - The route tests: auth required, scope applied, 404 when the graph is off.
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm --filter @rag/services test -- cfr-references graph-answer && pnpm --filter @rag/mcp test && pnpm --filter @rag/api test -- graph`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add packages/services/src/cfr-references.ts packages/services/src/cfr-references.test.ts packages/services/src/graph-answer.ts packages/services/src/graph-answer.test.ts packages/services/src/audit.ts packages/services/src/index.ts apps/mcp/src/tools/cfr-references.ts apps/mcp/src/tools/cfr-references.test.ts apps/mcp/src/tools/graph-answer.ts apps/mcp/src/tools/graph-answer.test.ts apps/mcp/src/server.ts apps/mcp/src/server.test.ts apps/mcp/src/tool-schemas.test.ts apps/api/src/routes/graph.ts apps/api/src/routes/graph.test.ts apps/api/src/server.ts docs/reference/MCP.md docs/reference/API.md
git commit -m "feat: cfr_references and graph_answer tools, services and routes"
```

### Task 17: The per-knowledge-base graph evaluation harness

**Files:**

- Create:
  - `tests/e2e/src/eval/graph-eval.ts` (pure scoring)
  - `tests/e2e/src/eval/run-graph-eval.ts` (the runner)
  - `tests/e2e/src/eval/graph-eval-db.ts` (externalId lookup and the build summary)
  - `tests/e2e/vitest.eval.config.ts` (the unit-test config for pure `src/eval` tests)
- Modify: `tests/e2e/package.json` (scripts `"eval:graph": "tsx src/eval/run-graph-eval.ts"` and `"test:eval": "vitest run --config vitest.eval.config.ts"`), `docs/evaluation/EVALUATION.md`
- Test: `tests/e2e/src/eval/graph-eval.test.ts`

`tests/e2e/vitest.config.ts` includes only `src/specs/**/*.spec.ts` and boots Docker in its global setup, so a colocated `src/eval/*.test.ts` would never run under it. `vitest.eval.config.ts` sets `include: ["src/eval/**/*.test.ts"]`, has no `globalSetup`, and turns off file parallelism. Plan 12 reuses this config and script for its own pure tests.

**Interfaces:**

- Consumes: Tasks 15 and 16, `loadGoldSet` and `validateGoldSet` (`gold-set.ts`), `scoreGoldRun` (`gold-eval.ts`), `buildJudgePrompt`, `parseJudgeReply` and `aggregateFaithfulness` (`faithfulness.ts`), `resolveAuthorizationScope` and `askQuestion` (`@rag/services`), and `bootCore` (`@rag/runtime`).
- Produces (**the evaluation entry point**):

```ts
export type GraphEvalArm = "baseline" | "graph";
export interface GraphEvalObservation extends GoldObservation {
  arm: GraphEvalArm;
  /** Cited documents whose source is outside the knowledge base: each one fails the run. */
  outsideKnowledgeBase: string[];
  /** ceil(chars(question + context passages) / 4). An estimate; the generator reports no usage. */
  contextTokensEstimate: number;
  latencyMs: number;
  graphPassages: number;
  judge?: FaithfulnessResult;
}
export interface GraphEvalReport {
  knowledgeBase: string;
  arms: Record<
    GraphEvalArm,
    {
      gold: GoldReport;
      faithfulness?: FaithfulnessSummary;
      tokens: { p50: number; p95: number };
      latency: { p50: number; p95: number };
      outsideKnowledgeBase: Array<{ id: string; documentIds: string[] }>;
    }
  >;
  build: GraphBuildSummaryRow[];
  extractJobs: { count: number; p50Ms: number; p95Ms: number; totalMs: number };
  passed: boolean;
}
export function scoreGraphEval(
  knowledgeBase: string,
  questions: readonly GoldQuestion[],
  observations: readonly GraphEvalObservation[],
  build: GraphBuildSummaryRow[],
  extractJobs: GraphEvalReport["extractJobs"],
): GraphEvalReport;
export function outsideKnowledgeBase(
  citedSourceIds: ReadonlyMap<string, string>,
  knowledgeBaseSourceIds: readonly string[] | null,
): string[];
```

`FaithfulnessResult` and `FaithfulnessSummary` are the existing exports of `tests/e2e/src/eval/faithfulness.ts` (`parseJudgeReply` returns most of a `FaithfulnessResult`; `aggregateFaithfulness` returns the summary).

The runner is read-only against an existing, synced deployment database inside the boundary. It never calls `truncateAll`.

- **Environment:**

  | Variable                    | Meaning                                                    |
  | --------------------------- | ---------------------------------------------------------- |
  | `GOLD_SET_PATH`             | The knowledge base's own gold set, kept outside every repo |
  | `GRAPH_EVAL_KNOWLEDGE_BASE` | A consumer id in `CONSUMER_KNOWLEDGE_BASES`                |
  | `GRAPH_EVAL_OUT`            | A path outside the repo                                    |
  | `GRAPH_EVAL_JUDGE=1`        | Turns on the LLM judge                                     |
  | config env                  | `DATABASE_URL` and the rest, as the deployment runs        |

- **Scope:** `resolveAuthorizationScope({ kind: "admin", consumerId: kb }, deps.scopeResolver)`. Every question runs under it with `consumerId = kb`.
- **The two arms.** Each question runs both arms in alternating order.
  - **baseline:** `askQuestion(..., { neighborExpansion, minDenseSimilarity })`.
  - **graph:** `askQuestion` with `graphContext: graphContextOptions(config, "answer")`. This is the same pipeline that `ask` uses when the knowledge base's switch is on, without flipping the switch.
- **Outputs:** the JSON report goes to `GRAPH_EVAL_OUT`. Stdout gets aggregate numbers only, never question or answer text.
- **Exit code:** 1 when any outside-knowledge-base citation or fabricated citation occurs, or when the gold set fails validation.
- **Build cost:** `graphBuildSummary` over the knowledge base's sources, plus pg-boss `pgboss_v12.job` rows for `rag.graph_extract` (`completed_on − started_on`) whose `data->>'documentId'` belongs to those sources.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `a citation outside the knowledge base fails the run`
  - `scores both arms with the gold metrics and reports p50 and p95 tokens and latency`
  - `an admin knowledge base of null sources has no outside citations`
  - `the judge summary is absent unless the judge ran`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm --filter @rag/e2e test:eval -- graph-eval`. Expected: FAIL.
- [ ] **Step 3: Implement.** Document the run in `EVALUATION.md`: the environment, what stays inside the boundary, and the LLM-judge biases (position, verbosity and self-preference; the arms alternate order).
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command, then `pnpm --filter @rag/e2e exec tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add tests/e2e/vitest.eval.config.ts tests/e2e/src/eval/graph-eval.ts tests/e2e/src/eval/graph-eval.test.ts tests/e2e/src/eval/run-graph-eval.ts tests/e2e/src/eval/graph-eval-db.ts tests/e2e/package.json docs/evaluation/EVALUATION.md
git commit -m "feat(e2e): per-knowledge-base graph evaluation (eval:graph)"
```

### Task 18: The volume test at the expected size

The Plan 1 ruling moved the 30M run here, before build-order step 2 completes.

**Files:**

- Modify: `packages/db/src/graph-volume.live.test.ts`. It gains EXPLAIN checks for `visibleHomeNodes`, `visibleHomeCitations` and `visibleGraphContextChunks`, and for a Seq Scan on `documents` or `document_acl_entries`. It also seeds 5% of evidence as `home`.

- [ ] **Step 1: Extend the test.** The new reads use their partial indexes, and no read plan has a Seq Scan on `graph_evidence`, `documents` or `document_acl_entries`.
- [ ] **Step 2: Run at the expected size.** Run `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan02 GRAPH_VOLUME_ROWS=30000000 pnpm --filter @rag/db test -- graph-volume`. Expected: PASS. Record p50 and p95 per read in the commit body and the handoff note.
- [ ] **Step 3: Watch the backfill locks.** During a backfill of one eCFR title, as the Task 19 setup does, sample `SELECT * FROM pg_stat_slru WHERE name LIKE 'Multi%'` and `SELECT max(mxid_age(datminmxid)) FROM pg_database` every minute. Record the peaks. If multixact members grow without bound, lower `GRAPH_EXTRACT_BATCH_SIZE` and run a single worker replica for the backfill, then note that in D-46.
- [ ] **Step 4: Commit**

```bash
git add packages/db/src/graph-volume.live.test.ts
git commit -m "test(db): graph volume test covers home and context reads at 30M rows"
```

### Task 19: The first eCFR evaluation, D-46 and the architecture docs

**Files:**

- Create: `docs/evaluation/GRAPH-EVAL-ECFR.md`, with aggregate numbers only and no question or answer text
- Modify:
  - `docs/architecture/DECISIONS.md`: D-46
  - `docs/architecture/ARCHITECTURE.md`: a graph row in "Invariants — don't break", and "What this system is not" reconciled with D-45 (Plan 1 ledger)
  - `packages/graph/AGENTS.md`

**Interfaces:**

- Consumes: Task 17's report.

D-46 records:

- the owner's decisions of 2026-12-29 (see "Owner decisions" above);
- the switches: `GRAPH_ENABLED`, the per-source build switch, the per-knowledge-base `ask` switch, why the knowledge-base switch has its own table (no consumers table; configuration grants sources), and that the graph tools need no knowledge-base switch;
- the reconcile trigger and backfill (deviations 1 and 2);
- home evidence (deviation 3);
- `uses_term` deferred (deviation 4);
- builder selection by content;
- the Task 14 connector change and its eval results, before and after;
- the evaluation result and the owner's decision on which knowledge bases get the `ask` switch;
- the timing side channel, left open.

- [ ] **Step 1: Gold set, drafted by the implementer and approved by the owner's team.** Everything in this step stays inside the boundary, and the gold set never enters any repo.
  1. **Pull candidates.** From `audit_log` rows written with `AUDIT_LOG_CONTENT=full`, pull the `ask` questions of each knowledge base under test, through the identifier redaction pack, as `docs/evaluation/EVAL-GOLD-SET-GUIDE.md` describes. Drop refused questions and duplicates.
  2. **Draft.** For each candidate, draft the expected citations (`relevant`, as eCFR section external ids) and, where it helps, `expectedAnswer`. Mark each one `verifiedBy` empty. Include:
     - multi-hop questions, whose answer needs a section the retrieved section cites;
     - definition questions, whose answer needs a definitions section (Task 14 makes these parseable);
     - questions the knowledge base does not cover (empty `relevant`).
  3. **Review.** Send the draft to the owner's team. They correct the expected citations and approve the set. Record who approved it and when in each question's `verifiedBy` and `verifiedOn`.
  4. **Gate.** The evaluation counts only after that approval. Store the approved file at `GOLD_SET_PATH`, outside every repo.
- [ ] **Step 2: Set up, inside the boundary.** Run Step 3's "before" run first, while the environment still runs `origin/main`.
  1. Deploy the branch to the evaluation environment with `GRAPH_ENABLED=true`. Every knowledge base's `ask` switch stays off.
  2. Turn on the build switch of each eCFR source (`POST /sources/:id/graph { "build": true }`).
  3. Wait until each eCFR source has re-synced with the Task 14 connector and `graphBuildSummary` shows `stale = 0`.
- [ ] **Step 3: eCFR before and after for Task 14.**
  1. **Before**, against the deployment running `origin/main` before Step 2: `GOLD_SET_PATH=<path> pnpm eval:gold`.
  2. **After**, once Step 2 is done, with every `ask` switch still off: the same command.
  3. Record both runs. If recall or MRR dropped, or a fabricated citation appeared, stop and report to the owner before Step 4.
- [ ] **Step 4: Run each knowledge base.** Run `GOLD_SET_PATH=<path> GRAPH_EVAL_KNOWLEDGE_BASE=<consumerId> GRAPH_EVAL_OUT=<path> GRAPH_EVAL_JUDGE=1 pnpm --filter @rag/e2e eval:graph`. Expected: exit 0, with zero outside-knowledge-base and zero fabricated citations.
- [ ] **Step 5: Record the results.** For each knowledge base and arm, record in `GRAPH-EVAL-ECFR.md`:
  - recall@k and MRR, split by multi-hop, definition and other questions;
  - faithfulness;
  - p50 and p95 tokens and latency;
  - build cost;
  - the Task 14 runs: `pnpm eval` and the eCFR `pnpm eval:gold`, before and after;
  - who approved the gold set, and when.

  State the result plainly: graph context helps, hurts or makes no difference on this set, and for which knowledge bases.

- [ ] **Step 6: Owner decision.** Send the owner the evaluation result. Ask which knowledge bases, if any, get the `ask` switch turned on (`PUT /admin/consumers/:consumerId/graph`). Record the answer in D-46. Do not turn on any knowledge base's switch without the owner's decision.
- [ ] **Step 7: Commit**

```bash
git add docs/evaluation/GRAPH-EVAL-ECFR.md docs/architecture/DECISIONS.md docs/architecture/ARCHITECTURE.md packages/graph/AGENTS.md
git commit -m "docs: D-46 eCFR graph slice and first evaluation result"
```

## Done when

- **Engine.** In `~/dev/graphrag` on `feat/engine-ecfr`: `pnpm test && pnpm typecheck` pass (pre-existing failures as recorded in Task 1), and `dist-pack/graphrag-engine-0.2.0.tgz` is built and its sha256 is recorded in `packages/graph/AGENTS.md`.
- **generic-rag.** In `~/dev/generic-rag-ecfr` on `feat/graph-ecfr`, all of these pass:
  - `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan02 pnpm -r build && pnpm -r --filter '!@rag/*e2e' run test`, with the graph live suites running rather than skipping;
  - `pnpm typecheck`, `pnpm lint` and `pnpm format:check`;
  - `pnpm eval`, no worse than the base branch (the Task 14 gate);
  - `docker build` for worker, api and mcp from the repo root.
- **Tests and measurements.** The leak test passes with the Task 8 and 9 cases. The 30M volume run's p50 and p95 numbers and the multixact peaks are recorded.
- **Off means unchanged, with one approved exception.** With `GRAPH_ENABLED` unset, or with a knowledge base's `ask` switch off, generic-rag behaves as before: no graph jobs (when unset), no graph tools or routes (when unset), and no graph read in `ask`. The exception is Task 14: its connector change shows up in `ask` over eCFR sources even with every switch off. The owner approved it, gated by `pnpm eval`, and its before and after runs are recorded.
- **The evaluation.** The gold set was drafted by the implementer and approved by the owner's team. The first eCFR evaluation has run for at least one knowledge base, `GRAPH-EVAL-ECFR.md` records it, and the owner's decision on each knowledge base's `ask` switch is in D-46.
- **Nothing published without the owner.** No branch is pushed and no PR is opened without the owner's go-ahead.
