# Plan 12: The full evaluation run, per knowledge base — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run spec §13 for each knowledge base (eCFR, SharePoint with prose and summaries, and code with the agent tools across repos) as real-scoped identities with a leak arm. Each run compares arms and reports quality, tokens and latency (p50 and p95), and build cost. It fails hard on any leak, any fabricated citation or any citation from outside the knowledge base. The result is one decision document per knowledge base recommending which of `graph_ask`, `graph_summaries`, `GRAPH_CONTEXT_LINKS` and `GRAPH_CODE_TOOLS_ENABLED` to turn on. The owner decides, and the decision goes in a D-record (spec §14 step 8).

**Architecture:** Everything lives in generic-rag's `tests/e2e/src/eval/` and extends Plan 2's harness (`eval:graph`, `scoreGraphEval`, `GraphEvalReport`, `graph-eval-db.ts`) rather than forking it. The eCFR and SharePoint runner widens Plan 2's two arms to four:

| Arm         | What it runs                                                                                                                 |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `baseline`  | `askQuestion` with no graph context (hybrid search, plus reranking where the deployment has one)                             |
| `graph`     | `graphAnswer` with `graphContextOptions(config, "answer")`, links off and `summaries.passages = 0` (cites and prose context) |
| `links`     | `graph`, plus `graphContextEdges({ links: true })` (Plan 9)                                                                  |
| `summaries` | `graph`, plus `summaries.passages` from config (Plan 10)                                                                     |

Each arm runs several times, because generation is stochastic, under an identity built from real OIDC claims through the production scope path. A second, narrower identity runs every arm once as the leak arm. The leak check is independent of the graph code: every document that reaches a caller (citations, summary citations, and the audit row's `doc_ids`, which include graph-added passages and summary documents) must pass the search-side predicates (`aclPredicate`, `servableDocumentPredicate`, lifecycle and source scope) for that caller.

The code runner has three arms:

- `oracle`: the gold question's reference tool call, run as is;
- `search-agent`: a small agent loop over the deployment's `Generator.complete` that has only hybrid search;
- `graph-agent`: the same loop with search plus the eight code tools of Plans 7 and 8.

Answers are scored on exact precision and recall over repos, files, symbols and packages, split into single-repo and cross-repo questions. A pure `recommendSwitches` turns the reports into recommendations, and `renderDecisionDoc` writes them with aggregate numbers only.

**Tech Stack:** TypeScript 5.9.3, Node ≥22.12, pnpm 9.12.0, Vitest 4.1.12, tsx, Postgres 16. No new external dependency. `tests/e2e` gains the workspace dependency `@rag/graph`.

**Spec:** `docs/superpowers/specs/2026-12-28-graphrag-design.md`: §2 (agents work in one repo across many; several knowledge bases), §3 (goals: exact cross-repo answers, resolution confidence scored separately; anti-goals: nothing a caller couldn't get through search, bounded cost), §10, §11, §13 and §14 step 8. Upstream contracts: Plan 2 (Task 15–17 Interfaces, owner decision 3 on gold sets), Plan 4 (`resolveUserScope`, `oidcTokenIdentity`), Plan 7 and Plan 8 ("Interfaces Plan 12 builds on"), Plan 9 (`graphContextEdges`, Task 7), Plan 10 ("Interfaces for Plan 12"). Plan index: `docs/superpowers/plans/2026-12-28-graphrag-plan-index.md`.

## Global Constraints

- **Branch and worktree.** Start only after Plans 7, 8, 9 and 10 have merged to generic-rag `origin/main`. Never touch `~/dev/generic-rag`; another session holds it.

  ```bash
  git -C ~/dev/generic-rag-graph fetch origin
  git -C ~/dev/generic-rag-graph worktree add ../generic-rag-graph-eval -b feat/graph-eval origin/main
  ```

  Paths below are relative to `~/dev/generic-rag-graph-eval`. On a fresh worktree run `pnpm install && pnpm -r build` first.

- **Read first:** the root `AGENTS.md`, `tests/e2e/AGENTS.md`, `docs/evaluation/EVALUATION.md` (the faithfulness design, the calibrated-judge section and the egress caveat) and `docs/evaluation/EVAL-GOLD-SET-GUIDE.md`.
- **Only `tests/e2e`, `docs/evaluation`, `docs/architecture/DECISIONS.md` and `pnpm-lock.yaml` change.** This plan changes no package code. If an upstream export this plan names is missing from `@rag/services`, `@rag/graph`, `@rag/db` or `@rag/core`, stop and report it; don't patch it here.
- **Real content stays outside every repo.** That covers gold sets, identity files, JSON reports and answer text. The runners refuse any `GOLD_SET_PATH`, `GRAPH_EVAL_IDENTITIES` or `GRAPH_EVAL_OUT` inside a git work tree (Task 4). Committed docs hold aggregate numbers only: no question or answer text, no document, repo, site, source or identity names or ids, and no question ids.
- **Gold sets (owner's decision, applied to every gold set here).** The implementer drafts them from `AUDIT_LOG_CONTENT=full` audit rows. Code questions are written for the purpose, because the code tools have no user audit rows yet (§13), and each one is marked `origin: "written"`. The team that owns the content labels each question: `CODEOWNERS` or repo admins for code, site owners for SharePoint, and the eCFR source's owning team. The owner's team approves the set. A set counts only after that approval.
- **Real identities.** Every run acts as an identity built from real OIDC claims through `resolveOidcPrincipal` and `resolveAuthorizationScope` (and `resolveUserScope` for code). Never use an admin scope, and never use Plan 2's admin-narrowed scope (see contradiction 3). The audit rows these runs write carry `actor: "graph-eval"`, never the person's object id.
- **Hard fails.** Any leak, any fabricated citation, or any citation from outside the knowledge base (summary-citation documents included) fails the run. The run exits 1, and no decision document may then recommend `on`.
- **The judge is advisory.** `EVALUATION.md` says judge output must be labelled "judge unvalidated" until its calibration conditions hold. It is reported with that label and never enters a recommendation rule.
- **Nothing is switched on by this plan.** The runners use `mode: "answer"` options and an in-process `config.graph.codeTools = true`. They never write `knowledge_base_settings` or change deployment environment variables. Turning on prose and summaries for the SharePoint sources being evaluated spends model budget (Plan 10), so it needs the owner's go-ahead (Task 10).
- **Tests.**
  - Unit tests make no network or model calls.
  - Pure tests sit next to their files as `src/eval/*.test.ts` and run with `pnpm --filter @rag/e2e test:eval`, Plan 2's script and `vitest.eval.config.ts`.
  - The one DB test is a spec run against `postgres://rag:rag@localhost:5432/rag_graph_plan12`. Create that database once with `psql postgres://rag:rag@localhost:5432/postgres -c 'CREATE DATABASE rag_graph_plan12'`. Never use the shared `rag` database.
  - Live runs refuse to start without `GRAPH_EVAL_LIVE=1` (exit 2).
- **Carried from Plan 1.**
  - An 800-line cap per file.
  - Use pino, never `console.*`. Runners print aggregates only to stdout.
  - Don't create or edit lint or formatter configs, or `.env`.
  - Conventional commits with scopes (`feat(e2e):`, `docs:`), staged by name. No attribution lines.

## Settled here (my calls)

- **Repeats.** `GRAPH_EVAL_REPEATS` (default 3, range 1–10) runs per model-backed arm for the primary identity. Each metric is reported as the mean and sample standard deviation across repeats of the per-repeat macro average. The `oracle` arm is deterministic and runs once. Arm order rotates with `(repeat + questionIndex) mod arms`, which extends Plan 2's alternation to four arms.
- **Citation correctness** is computed in the harness, as `EVALUATION.md` design rule 3 requires: the cited document externalIds are compared with `relevant`, on answerable questions. Summary citations count toward the outside-knowledge-base and leak checks, but not toward citation precision. A summary names up to 20 documents, which would swamp the metric. The share of answers citing a summary is reported separately.
- **Tokens** are estimated as `ceil(chars / 4)` over everything the counting generator passes to `answer`, `answerStream` and `complete` (question, passages, summary passages, prompt and output). The generator reports no usage.
- **Resolution confidence (§3)** is scored from what the user can see. For `symbol_references`, `symbol_callees` and `code_impact` reference calls, the oracle also runs with `confidence: ["resolved"]` (arm `oracle-resolved`). `getGraphLinkState` stats are never read: Plans 7 and 8 mark them system data.
- **Recommendation bars (owner-confirmed 2026-12-30)**, encoded as `RECOMMENDATION_BARS` in Task 8:
  - a gain of at least 0.05 on a primary metric (citation recall or recall@5; file recall for code) that also exceeds 2 × the repeat standard deviation;
  - no category drops by that margin;
  - p95 latency at most 1.5 times the comparison arm;
  - p95 tokens at most 2 times the comparison arm;
  - at least 10 answerable questions per category behind a category-level claim.
- **Leak arm.**
  - **The narrow identity** is required for SharePoint and code, and optional for eCFR (eCFR documents carry no per-document ACLs). It must see strictly fewer of the knowledge base's documents than the primary identity, or the runner refuses to start.
  - **The source pick** applies where a knowledge base has two or more sources. The primary identity runs again with `sourceIds` set to every knowledge-base source except the one holding the most `relevant` documents, and nothing from the excluded source may surface.
  - **Code** also checks that static and admin static principals get `USER_IDENTITY_REQUIRED`.

## Review Focus

1. **A graph-added passage or a summary carries a document the narrow identity can't read.** The run must fail, even if the answer never cites it. Test: Task 3, `a surfaced document the identity cannot read is a leak and fails the run`.
2. **A summary citation lists a document from outside the knowledge base.** The run must fail. Test: Task 2, `a summary citation's document outside the knowledge base fails the run`.
3. **The arms differ by less than the run-to-run spread.** The verdict must be `inconclusive`, never `on`. Test: Task 8, `a gain inside the repeat spread is inconclusive`.
4. **The code agent names a file that no tool returned to it.** This is a fabricated citation. Test: Task 6, `an answer naming a file no tool returned is a fabricated citation`.
5. **A tool result imitates the agent's reply protocol.** It stays data and is never executed. Test: Task 6, `a tool result that imitates the reply protocol stays data`.
6. **The leak identity sees as much as the primary identity.** The leak arm would prove nothing, so the runner must refuse. Test: Task 3, `a narrow identity that sees every primary document is refused`.
7. **An output, gold-set or identities path inside a repo.** The runner must refuse before reading anything. Test: Task 4, `refuses an output, gold set or identities path inside a git work tree`.

## Contradictions found (flagged for the team lead and owner)

1. **§13 has no numeric pass bars.** Its only fixed failures are an outside-knowledge-base citation and a leak. The bars here are owner-confirmed 2026-12-30 (see "Settled here").
2. **The baseline may have no reranker.** §13 and the platform's §9.7 experiment compare against hybrid search with reranking. But `RERANK_PROVIDER` defaults to `none`, and both rerankers that are built (Cohere and Jina) are hosted, so each call is an egress event. An air-gapped boundary likely runs without one. Every report records `config.rerank.provider`, and a decision document says "baseline without reranking" when it is `none`.
3. **Plan 2's runner can't see per-document ACL documents.** It scopes through `resolveAuthorizationScope({ kind: "admin", consumerId })`. On `origin/main` that returns `aclPrincipals: []`, which serves source-mode documents only. SharePoint's per-document-ACL documents would be invisible, and the scope is no real identity. Plan 12 replaces it with real identities.
4. **Resolved: Plan 2's colocated `src/eval/graph-eval.test.ts` runs.** The `tests/e2e` Vitest config only includes `src/specs/**/*.spec.ts`, and its global setup needs Docker, so Plan 2 Task 17 adds `vitest.eval.config.ts` and the `test:eval` script. This plan reuses them and adds no config.
5. **`GRAPH_CONTEXT_LINKS` is global, but the decision is per knowledge base.** Page context exists only for markdown pages, and eCFR and SharePoint have none, so their `links` arm is expected to show `no-effect`. The combined recommendation for the flag is `on` only if no knowledge base with `graph_ask` on is worse with it.
6. **`GRAPH_CODE_TOOLS_ENABLED` is global and has its own gate.** It is also gated by the live fidelity sign-off line (Plans 6 and 7). The evaluation alone can recommend it but never unblock it: without that line, the verdict is `blocked`.
7. **generic-rag's `Generator` has no tool calling.** The code agent is therefore a JSON protocol over `complete` (Task 6), built only for evaluation.
8. **The code tools' audit rows hold canonical tool strings, not natural-language questions.** So §13's "code questions from the tools' own audit rows" yields calls, not questions.
9. **Plan 8 has no `pattern` fallback.** Spec §3 and §8's `pattern` confidence for service calls can't be measured, so only `exact` is scored.

## Not in this plan

- Changes to any package.
- Turning on any switch. The owner does that, after the D-record.
- The calibrated judge (`EVALUATION.md`, open).
- Evaluating `cfr_references`, `graph_summaries`, `graph_entities` or `graph_neighbors` on their own.
- The volume tests (Plans 1, 2 and 10) and the live git ACL fidelity run (Plans 6 and 7, run by the owner's team).
- The fixture leak tests for §13's specific cases: quarantine, label tightening, private and internal repos, deny entries, a revoked grant, and route keys. Plans 1, 2, 3, 6, 7, 8 and 10 own them as release blockers. This plan's leak arms check the live deployment as real identities on top of them.
- Mail.
- First-class knowledge bases (Plan 13).
- The timing side channel (Plan 2's decision record).

---

### Task 1: Graph gold sets — types and validation

**Files:**

- Create: `tests/e2e/src/eval/graph-gold.ts`
- Modify:
  - `tests/e2e/package.json`:
    - scripts `"eval:graph-code": "tsx src/eval/run-code-eval.ts"` and `"eval:graph-decision": "tsx src/eval/run-graph-decision.ts"`;
    - dependency `"@rag/graph": "workspace:*"`.
  - `pnpm-lock.yaml`
  - `docs/evaluation/EVAL-GOLD-SET-GUIDE.md`: a "Graph gold sets" section covering categories, the code format, labelling by the owning team, and approval.
- Test: `tests/e2e/src/eval/graph-gold.test.ts`

**Interfaces:**

- Consumes: `GoldQuestion`, `GoldSetIssue`, `validateGoldSet`, `loadGoldSet` (`gold-set.ts`).
- Produces:

```ts
export const GRAPH_GOLD_CATEGORIES: {
  ecfr: readonly ["multi-hop", "definition", "other", "uncovered"];
  sharepoint: readonly ["local", "global", "uncovered"];
};
export interface GraphGoldQuestion extends GoldQuestion {
  category:
    "multi-hop" | "definition" | "other" | "local" | "global" | "uncovered";
  origin: "audit" | "written";
  labelledBy: string; // the owning team
}
export const CODE_EVAL_TOOLS: readonly [
  "find_symbol",
  "symbol_references",
  "symbol_callees",
  "code_impact",
  "package_dependents",
  "package_dependencies",
  "service_consumers",
  "service_dependencies",
];
export type CodeEvalTool = (typeof CODE_EVAL_TOOLS)[number];
/** repos: slugs; files: "<repo slug>:<path>"; symbols: symbol keys; packages: package keys. */
export interface CodeAnswerSets {
  repos?: string[];
  files?: string[];
  symbols?: string[];
  packages?: string[];
}
export interface CodeGoldQuestion {
  id: string;
  query: string;
  category: "single-repo" | "cross-repo";
  origin: "audit" | "written";
  reference: { tool: CodeEvalTool; args: Record<string, unknown> };
  expected: CodeAnswerSets;
  labelledBy: string;
  verifiedBy: string;
  verifiedOn: string;
}
export function validateGraphGoldSet(
  kind: "ecfr" | "sharepoint",
  questions: readonly GraphGoldQuestion[],
): GoldSetIssue[];
export function validateCodeGoldSet(
  questions: readonly CodeGoldQuestion[],
): GoldSetIssue[];
export async function loadCodeGoldSet(
  path: string,
): Promise<CodeGoldQuestion[]>;
```

`validateGraphGoldSet` returns `validateGoldSet`'s issues, plus these:

- the category is not one of the kind's categories;
- `uncovered` is used without an empty `relevant`, or an empty `relevant` has any other category;
- `origin` is missing;
- `labelledBy`, `verifiedBy` or `verifiedOn` is empty on any question. Approval covers every question, not only those with an `expectedAnswer`.

`validateCodeGoldSet` checks for:

- duplicate ids and empty queries;
- a tool outside `CODE_EVAL_TOOLS`;
- `expected` with no set present (an empty array is allowed: it asserts "none");
- a file without `<repo>:<path>`, a symbol not starting `symbol:`, a package not starting `package:`;
- an empty `labelledBy`, `verifiedBy` or `verifiedOn`.

Plan 2's `vitest.eval.config.ts` (`include: ["src/eval/**/*.test.ts"]`, no `globalSetup`) and `test:eval` script run these tests. If either is missing on the base, stop and report it.

- [ ] **Step 1: Write the failing tests:**
  - `accepts an approved eCFR set with every category`
  - `rejects a category from another knowledge base kind`
  - `uncovered requires an empty relevant list, and an empty list requires uncovered`
  - `rejects any question without labelledBy, verifiedBy and verifiedOn`
  - `rejects a code question with an unknown tool or no expected set`
  - `rejects malformed file, symbol and package entries`
  - `an empty expected set is allowed`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm install && pnpm --filter @rag/e2e test:eval -- graph-gold`. Expected: FAIL (`graph-gold.js` not found).
- [ ] **Step 3: Implement** `graph-gold.ts`, the scripts and the guide section.
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command, then `pnpm --filter @rag/e2e typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add tests/e2e/package.json pnpm-lock.yaml tests/e2e/src/eval/graph-gold.ts tests/e2e/src/eval/graph-gold.test.ts docs/evaluation/EVAL-GOLD-SET-GUIDE.md
git commit -m "feat(e2e): graph gold set types and validation"
```

### Task 2: Arms, repeats and measurement

**Files:**

- Create: `tests/e2e/src/eval/graph-arms.ts`, `tests/e2e/src/eval/counting-generator.ts`
- Modify: `tests/e2e/src/eval/graph-eval.ts` (Plan 2)
- Test: `tests/e2e/src/eval/graph-arms.test.ts`, `tests/e2e/src/eval/counting-generator.test.ts`, `tests/e2e/src/eval/graph-eval.test.ts` (Plan 2's, extended)

**Interfaces:**

- Consumes:
  - `graphContextOptions`, `GraphContextOptions` (`@rag/services`, Plans 2, 9 and 10);
  - `graphContextEdges` (`@rag/graph`, Plan 9);
  - `Config` and `Generator` (`@rag/core`);
  - `AskResult.summaryCitations` (Plan 10);
  - Task 1's `GraphGoldQuestion`.
- Produces:

```ts
// graph-arms.ts
export type GraphEvalArm = "baseline" | "graph" | "links" | "summaries"; // widens Plan 2's
export const GRAPH_EVAL_ARMS: readonly GraphEvalArm[];
/** undefined for baseline. Throws when GRAPH_ENABLED is off. "summaries" uses config's passages; 0 → throws. */
export function armGraphContext(
  config: Config,
  arm: GraphEvalArm,
): GraphContextOptions | undefined;
export function armOrder(
  arms: readonly GraphEvalArm[],
  repeat: number,
  questionIndex: number,
): GraphEvalArm[];

// counting-generator.ts
export interface GenerationCount {
  promptChars: number;
  completionChars: number;
  calls: number;
}
/** Counts what answer/answerStream/complete send and return; screen passes through uncounted. take() returns and resets. */
export function countingGenerator(inner: Generator): {
  generator: Generator;
  take(): GenerationCount;
};

// graph-eval.ts (extends Plan 2's types; Plan 2's fields keep their meaning)
export interface GraphEvalObservation extends GoldObservation {
  /* Plan 2: arm, outsideKnowledgeBase, contextTokensEstimate, latencyMs, graphPassages, judge? */
  repeat: number;
  identity: "primary" | "narrow" | "source-pick";
  tokensEstimate: number; // ceil((promptChars + completionChars) / 4)
  contextChunkIds: string[]; // AskResult.retrieved chunk ids, sorted
  summariesSent: number; // audit_log.summary_ids length for this answer
  summaryCitations: number;
  leaks: string[]; // filled by Task 3
}
export interface Stat {
  mean: number;
  sd: number;
  n: number;
}
export interface ArmQuality {
  recallAt5: Stat;
  mrr: Stat;
  citationPrecision: Stat;
  citationRecall: Stat;
}
export interface GraphArmReport {
  /* Plan 2's arm entry: gold (repeat 0), faithfulness?, tokens, latency, outsideKnowledgeBase */
  repeats: number;
  quality: ArmQuality;
  byCategory: Record<string, ArmQuality & { answerable: number }>;
  summaryCitationRate: number;
  /** links and summaries arms: true when, for every question and repeat, contextChunkIds equal the
   *  graph arm's and summariesSent is 0 (summary passages are not chunks, so chunk ids alone can't tell). */
  contextIdenticalToGraph?: boolean;
  fabricated: Array<{
    id: string;
    repeat: number;
    identity: string;
    externalIds: string[];
  }>;
  leaks: Array<{ id: string; identity: string; documentIds: string[] }>;
}
// GraphEvalReport: arms becomes Partial<Record<GraphEvalArm, GraphArmReport>>; adds
//   label: string; kind: "ecfr" | "sharepoint"; rerankProvider: string;
//   gold: { questions: number; byCategory: Record<string, number>; origin: { audit: number; written: number }; approvedOn: string };
//   jobs: Record<"rag.graph_link" | "rag.graph_extract_prose" | "rag.graph_summarize", GraphEvalReport["extractJobs"]>;
//   llmTokens: { prose: number; summary: number };
export function citationPrecisionRecall(
  q: GoldQuestion,
  o: GoldObservation,
): { precision: number; recall: number } | null; // null when relevant is empty
export function statOf(values: readonly number[]): Stat; // sample sd; sd 0 when n < 2
```

How the pieces work:

- **`armGraphContext`** starts from `graphContextOptions(config, "answer")` and overrides `startKinds` and `edgeKinds` with `graphContextEdges({ links })`. It sets `summaries.passages` to 0, except in the `summaries` arm.
- **`scoreGraphEval`** scores only `identity: "primary"` observations for quality. Fabricated citations, outside-knowledge-base citations and leaks are collected from every identity. `passed` is false when any of the three is non-empty in any arm.
- **The outside-knowledge-base check** runs Plan 2's `outsideKnowledgeBase` over each citation's source, and also over every `summaryCitations[].sourceId` and every document in `summaryCitations[].documents`.

- [ ] **Step 1: Write the failing tests.**
  - `graph-arms.test.ts`:
    - `baseline has no graph context`
    - `graph and links differ only in start and edge kinds`
    - `only the summaries arm offers summary passages`
    - `throws when graph is disabled`
    - `armOrder rotates so each arm leads equally often`
  - `counting-generator.test.ts`:
    - `counts question, passages and summary passages sent to answer, and the answer returned`
    - `counts complete prompts and replies`
    - `screen is not counted`
    - `take resets`
  - `graph-eval.test.ts`:
    - `a summary citation's document outside the knowledge base fails the run`
    - `citation precision and recall skip uncovered questions`
    - `reports mean and sd across repeats per arm and category`
    - `a fabricated citation in any repeat or identity fails the run`
    - `narrow observations never enter quality`
    - `flags a links arm whose context equals the graph arm's`
    - `a summaries arm that sent summaries is never flagged identical, even with equal chunk ids`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm --filter @rag/e2e test:eval -- graph-arms counting-generator graph-eval`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command and `pnpm --filter @rag/e2e typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add tests/e2e/src/eval/graph-arms.ts tests/e2e/src/eval/graph-arms.test.ts tests/e2e/src/eval/counting-generator.ts tests/e2e/src/eval/counting-generator.test.ts tests/e2e/src/eval/graph-eval.ts tests/e2e/src/eval/graph-eval.test.ts
git commit -m "feat(e2e): four graph eval arms with repeats, token counts and summary citation checks"
```

### Task 3: Real identities and the independent leak check

**Files:**

- Create: `tests/e2e/src/eval/eval-identities.ts`, `tests/e2e/src/eval/leak-check.ts`
- Modify: `tests/e2e/src/eval/graph-eval-db.ts` (Plan 2)
- Test: `tests/e2e/src/eval/eval-identities.test.ts`, `tests/e2e/src/eval/leak-check.test.ts`, `tests/e2e/src/specs/graph-eval-servable.spec.ts`

**Interfaces:**

- Consumes:
  - `resolveOidcPrincipal`, `oidcTokenIdentity` (Plan 4), `OidcConfig`, `Principal`, `AuthorizationScope` (`@rag/core`);
  - `resolveAuthorizationScope`, `resolveUserScope`, `UserScope` (`@rag/services`);
  - `aclPredicate`, `servableDocumentPredicate`, `resolveNeverAllowLabelIds`, `getSourceRepoSlug` (`@rag/db`, Plan 7);
  - `listGraphLlmRuns` (Plan 10).
- Produces:

```ts
// eval-identities.ts
export interface EvalIdentity {
  objectId: string;
  tenantId: string;
  clientId: string;
  claimValues: string[];
  scopes: string[];
}
export interface EvalIdentityFile {
  primary: EvalIdentity;
  narrow?: EvalIdentity;
}
export async function loadEvalIdentities(
  path: string,
): Promise<EvalIdentityFile>;
/** The principal OidcAuthProvider would build for this user's token, with oidc set and actor "graph-eval".
 *  Throws unless the clientId maps to `knowledgeBase` through oidcConfig.consumerMap. */
export function evalPrincipal(
  identity: EvalIdentity,
  oidcConfig: OidcConfig,
  knowledgeBase: string,
): Principal;

// leak-check.ts
export interface SurfacedItems {
  documentIds: string[];
  repoSlugs: string[];
}
export function surfacedFromAsk(
  result: AskResult,
  audit: { docIds: string[] } | null,
): SurfacedItems;
/** Citations' documentId and repo; repo slugs parsed from symbol:, file: and repo: keys in views. */
export function surfacedFromCodeResult(result: unknown): SurfacedItems;
export function findLeaks(
  s: SurfacedItems,
  servable: ReadonlySet<string>,
  readableSlugs: ReadonlySet<string> | null,
): string[];
/** Throws unless the narrow identity sees strictly fewer knowledge-base documents than the primary. */
export function assertNarrowIdentity(
  primaryCount: number,
  narrowCount: number,
): void;

// graph-eval-db.ts (added)
export async function servableDocumentIds(
  db: Db,
  scope: AuthorizationScope,
  neverAllow: readonly string[],
  documentIds: readonly string[],
): Promise<Set<string>>;
export async function servableDocumentCount(
  db: Db,
  scope: AuthorizationScope,
  neverAllow: readonly string[],
  sourceIds: readonly string[],
): Promise<number>;
export async function auditDocIdsForAnswer(
  db: Db,
  answerId: string,
): Promise<{ docIds: string[]; summaryIds: string[] } | null>;
export async function readableRepoSlugs(
  db: Db,
  sourceIds: readonly string[],
): Promise<Set<string>>;
export async function graphJobDurations(
  db: Db,
  job: string,
  key: "documentId" | "sourceId",
  sourceIds: readonly string[],
): Promise<GraphEvalReport["extractJobs"]>;
export async function llmTokensUsed(
  db: Db,
  sourceIds: readonly string[],
  sinceDays: number,
): Promise<{ prose: number; summary: number }>;
```

How the pieces work:

- **`evalPrincipal`** builds the claims payload `{ oid, tid, azp: clientId, scp: scopes.join(" "), idtyp: "user" }`. It then returns `{ ...resolveOidcPrincipal(claimValues, oidcConfig, payload), oidc: oidcTokenIdentity(payload), actor: "graph-eval" }`.
- **`servableDocumentIds`** builds one `SELECT` that composes:
  - `doc.id = ANY(...)`;
  - `doc.lifecycle_status = 'active'`;
  - `doc.source_id = ANY(scope.enforcedSourceIds)`, unless that is `null`;
  - `servableDocumentPredicate(await resolveNeverAllowLabelIds(db, neverAllow))`;
  - `aclPredicate(scope.aclPrincipals)`.

  It uses nothing from `graph-visibility.ts`: that independence is the point of the check.

- **`graphJobDurations`** generalizes Plan 2's extract-job query to a job name and a payload key. Read each job's payload type in its queue definition before choosing `documentId` or `sourceId`.

- [ ] **Step 1: Write the failing tests.**
  - `eval-identities.test.ts`:
    - `builds the principal the OIDC provider would, with oidc set`
    - `the eval principal's actor is graph-eval, never the person's oid`
    - `refuses a client that does not map to the knowledge base`
  - `leak-check.test.ts`:
    - `a surfaced document the identity cannot read is a leak and fails the run`
    - `audit doc ids count as surfaced even when uncited`
    - `a symbol key naming an unreadable repo is a leak`
    - `a narrow identity that sees every primary document is refused`
  - `graph-eval-servable.spec.ts` seeds documents the way `document-acl.spec.ts` does: a per-document-ACL document for alice, a quarantined document, an inactive document, and a document in a source outside the scope. Its tests:
    - `servableDocumentIds matches search's filters for alice and returns nothing for a sees-nothing identity`
    - `servableDocumentCount counts only active, servable, in-scope documents`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm --filter @rag/e2e test:eval -- eval-identities leak-check`, then `pnpm docker:up && E2E_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan12 E2E_SKIP_DOCKER_UP=1 pnpm --filter @rag/e2e test -- graph-eval-servable`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to verify they pass.** Run both Step 2 commands. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add tests/e2e/src/eval/eval-identities.ts tests/e2e/src/eval/eval-identities.test.ts tests/e2e/src/eval/leak-check.ts tests/e2e/src/eval/leak-check.test.ts tests/e2e/src/eval/graph-eval-db.ts tests/e2e/src/specs/graph-eval-servable.spec.ts
git commit -m "feat(e2e): real eval identities and a leak check independent of the graph reads"
```

### Task 4: The eCFR and SharePoint runner

**Files:**

- Create: `tests/e2e/src/eval/eval-paths.ts`
- Modify: `tests/e2e/src/eval/run-graph-eval.ts` (Plan 2), `docs/evaluation/EVALUATION.md` (the Plan 2 graph section)
- Test: `tests/e2e/src/eval/eval-paths.test.ts`

**Interfaces:**

- Consumes: Tasks 1–3; `askQuestion` and `graphAnswer` (Plan 2); `listSummaryGraphSources` (Plan 10); `bootCore`, `loadConfig`.
- Produces:

```ts
// eval-paths.ts
/** Throws when the path, or the directory it would be created in, is inside a git work tree. */
export function assertOutsideRepos(
  path: string,
  isInsideWorkTree: (dir: string) => boolean,
): void;
export function gitWorkTreeProbe(dir: string): boolean; // `git -C <dir> rev-parse --is-inside-work-tree`, false on error
```

**The runner's environment.** These are Plan 2's variables, plus the new ones:

| Variable                                                                           | Meaning                                                 |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `GRAPH_EVAL_LIVE=1`                                                                | Required, or exit 2                                     |
| `GRAPH_EVAL_KIND`                                                                  | `ecfr` or `sharepoint`                                  |
| `GRAPH_EVAL_IDENTITIES`                                                            | The identities file, outside every repo                 |
| `GRAPH_EVAL_REPEATS`                                                               | 1–10, default 3                                         |
| `GRAPH_EVAL_LABEL`                                                                 | `^[a-z0-9-]{1,40}$`, the only name a committed doc uses |
| `GOLD_SET_PATH`, `GRAPH_EVAL_KNOWLEDGE_BASE`, `GRAPH_EVAL_OUT`, `GRAPH_EVAL_JUDGE` | As in Plan 2                                            |

**Order of work:**

1. Check `GRAPH_EVAL_LIVE`, run `assertOutsideRepos` on all three paths, load the gold set, and run `validateGraphGoldSet`. Any failure exits 2 before boot.
2. Boot with the deployment config. Exit 2 if any of these holds:
   - `config.graph.enabled` is false;
   - the knowledge base is not a key of `config.auth.knowledgeBases`;
   - an identity's principal is refused by `evalPrincipal`;
   - `assertNarrowIdentity` throws (a narrow identity is required for `sharepoint`).
3. **Arms.**
   - `baseline`, `graph` and `links` always run.
   - `summaries` runs when `listSummaryGraphSources` over the knowledge base's sources is non-empty. Otherwise it is recorded as not applicable.
4. **Primary runs.** For each repeat, and each question in order, run the arms in `armOrder` with deps `{ ...deps, generator: counting.generator }`.
   - `baseline` calls `askQuestion` with Plan 2's baseline options.
   - The other arms call `graphAnswer` with `graphContext: armGraphContext(config, arm)`.
   - For each call, record the latency, `take()`, the audit doc ids for the `answerId`, the outside-knowledge-base and leak checks, and the observation.
5. **Leak runs.** Run every arm once as `narrow`. Where the knowledge base has two or more sources, also run every arm once as `source-pick`, with `requestedSourceIds` excluding the source that holds the most `relevant` documents. A source-pick leak is any surfaced document from the excluded source.
6. **The judge** (with `GRAPH_EVAL_JUDGE=1`) runs as in Plan 2, on repeat 0 for primary only, and is reported as "judge unvalidated".
7. **Build cost.** Plan 2's summary and extract jobs, plus `graphJobDurations` for the link, prose and summarize jobs, plus `llmTokensUsed(…, 30)`.
8. **Output.** Write the report to `GRAPH_EVAL_OUT`, print aggregates only, and exit 1 when `passed` is false.

- [ ] **Step 1: Write the failing tests:**
  - `refuses an output, gold set or identities path inside a git work tree` (fake probe)
  - `accepts a path whose parent is outside every work tree`
  - `a path that does not exist yet is checked through its nearest existing parent`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm --filter @rag/e2e test:eval -- eval-paths`. Expected: FAIL.
- [ ] **Step 3: Implement** `eval-paths.ts` and the runner changes. Document the new variables, the identities file format, the leak arms, repeats and the hard fails in `EVALUATION.md`. Keep `run-graph-eval.ts` under 800 lines; move helpers into `graph-eval-run.ts` if needed.
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command and `pnpm --filter @rag/e2e typecheck`. Then run `pnpm --filter @rag/e2e eval:graph` without `GRAPH_EVAL_LIVE`. Expected: PASS, and the last command exits 2 with its refusal line.
- [ ] **Step 5: Commit**

```bash
git add tests/e2e/src/eval/eval-paths.ts tests/e2e/src/eval/eval-paths.test.ts tests/e2e/src/eval/run-graph-eval.ts docs/evaluation/EVALUATION.md
git commit -m "feat(e2e): eval:graph runs four arms as real identities with leak arms"
```

### Task 5: Code scoring

**Files:**

- Create: `tests/e2e/src/eval/code-eval.ts`
- Test: `tests/e2e/src/eval/code-eval.test.ts`

**Interfaces:**

- Consumes:
  - Task 1's `CodeGoldQuestion`, `CodeAnswerSets` and `CodeEvalTool`;
  - Task 2's `Stat`;
  - the result types `CodeToolResult`, `CodeSymbolView`, `CodeLinkView`, `PackageUseView`, `PackageDependencyView` (Plan 7) and `ServiceToolResult`, `ServiceCallView`, `ServiceDependencyView` (Plan 8).
- Produces:

```ts
export type CodeArm =
  "oracle" | "oracle-resolved" | "search-agent" | "graph-agent";
export type CodeSets = Required<CodeAnswerSets>;
export function answerSetsFromTool(
  tool: CodeEvalTool,
  result: unknown,
): CodeSets;
export function answerSetsFromSearch(
  results: readonly SanitizedRetrievalResult[],
  slugBySource: ReadonlyMap<string, string>,
): CodeSets;
export function setScore(
  expected: readonly string[],
  got: readonly string[],
): { precision: number; recall: number }; // both empty → 1, 1
export interface CodeObservation {
  id: string;
  arm: CodeArm;
  repeat: number;
  identity: "primary" | "narrow";
  sets: CodeSets;
  fabricated: string[];
  outsideKnowledgeBase: string[];
  leaks: string[];
  toolCalls: number;
  steps: number;
  tokensEstimate: number;
  latencyMs: number;
  parseFailure: boolean;
  refused: boolean;
}
export interface CodeArmReport {
  repeats: number;
  byCategory: Record<
    "all" | "single-repo" | "cross-repo",
    Record<keyof CodeSets, { precision: Stat; recall: Stat; scored: number }>
  >;
  tokens: { p50: number; p95: number };
  latency: { p50: number; p95: number };
  toolCalls: { p50: number; p95: number };
  parseFailures: number;
  refusals: number;
  fabricated: Array<{ id: string; repeat: number; items: string[] }>;
  outsideKnowledgeBase: Array<{ id: string; sourceIds: string[] }>;
  leaks: Array<{ id: string; identity: string; items: string[] }>;
}
export interface CodeEvalReport {
  label: string;
  knowledgeBase: string;
  arms: Partial<Record<CodeArm, CodeArmReport>>;
  gold: {
    questions: number;
    byCategory: Record<string, number>;
    origin: { audit: number; written: number };
    approvedOn: string;
  };
  staticTokensRefused: boolean;
  build: GraphEvalReport["build"];
  jobs: GraphEvalReport["jobs"];
  passed: boolean;
}
export function scoreCodeEval(
  label: string,
  knowledgeBase: string,
  questions: readonly CodeGoldQuestion[],
  observations: readonly CodeObservation[],
  extra: Pick<CodeEvalReport, "staticTokensRefused" | "build" | "jobs">,
): CodeEvalReport;
```

**`answerSetsFromTool`, per tool.** "Citations" are the `CodeCitationView`s on each item, and a file is `<citation.repo>:<citation.path>`.

| Tool                                                 | repos                              | files                 | symbols                           | packages                           |
| ---------------------------------------------------- | ---------------------------------- | --------------------- | --------------------------------- | ---------------------------------- |
| `find_symbol`                                        | `items[].repo`                     | `items[]` `repo:path` | `items[].key`                     | none                               |
| `symbol_references`, `symbol_callees`, `code_impact` | the citations' repos               | the citations' files  | `items[].node.key` of kind symbol | `items[].node.key` of kind package |
| `package_dependents`                                 | `items[].repo`                     | the citations' files  | none                              | `items[].package.key`              |
| `package_dependencies`                               | `items[].publishedBy[].repo`       | the citations' files  | none                              | `items[].package.key`              |
| `service_consumers`, `service_dependencies`          | the citations' repos (and owners') | the citations' files  | none                              | none                               |

Precision and recall are scored only for sets present in `expected`. A question with `candidates` set, or with `found: false`, yields empty sets.

**`passed`** is false when any arm has a fabricated item, an outside-knowledge-base source or a leak, or when `staticTokensRefused` is false.

- [ ] **Step 1: Write the failing tests:**
  - `extracts repos, files, symbols and packages for each tool`
  - `scores only the sets the gold question names`
  - `both empty scores precision and recall 1`
  - `splits single-repo and cross-repo with mean and sd across repeats`
  - `static tokens not refused fails the run`
  - `a candidates result yields empty sets`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm --filter @rag/e2e test:eval -- code-eval`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add tests/e2e/src/eval/code-eval.ts tests/e2e/src/eval/code-eval.test.ts
git commit -m "feat(e2e): exact precision and recall scoring for code graph answers"
```

### Task 6: The code agent loop

**Files:**

- Create: `tests/e2e/src/eval/code-agent.ts`
- Test: `tests/e2e/src/eval/code-agent.test.ts`

**Interfaces:**

- Consumes: Task 5's `CodeSets`.
- Produces:

```ts
export const CODE_AGENT_PROMPT_VERSION = "code-agent@1";
export interface CodeAgentTool {
  name: string;
  description: string;
  argsHint: string; // one line, the tool's arguments and bounds
  run(args: Record<string, unknown>): Promise<{ text: string; sets: CodeSets }>;
}
export type AgentReply =
  | { kind: "call"; tool: string; args: Record<string, unknown> }
  | { kind: "final"; answer: string; sets: CodeSets };
export function buildAgentPrompt(
  question: string,
  tools: readonly CodeAgentTool[],
  transcript: readonly { tool: string; step: number; text: string }[],
): string;
export function parseAgentReply(
  raw: string,
  toolNames: ReadonlySet<string>,
): AgentReply | null;
export interface CodeAgentRun {
  final: (CodeSets & { answer: string }) | null;
  steps: number;
  toolCalls: Array<{ tool: string; ok: boolean }>;
  seen: CodeSets; // union of every tool result's sets
  parseFailure: boolean;
  refused: boolean;
}
export async function runCodeAgent(input: {
  question: string;
  tools: readonly CodeAgentTool[];
  complete: (prompt: string) => Promise<string>;
  maxSteps: number;
}): Promise<CodeAgentRun>;
/** Items in final that are not in seen. */
export function fabricatedInAnswer(final: CodeSets, seen: CodeSets): string[];
```

**Protocol** (`code-agent@1`):

- **The reply** is exactly one JSON object, optionally inside a single fenced `json` block, and nothing else. It is either `{"call":{"tool":"<name>","args":{...}}}` or `{"final":{"answer":"<text>","repos":[],"files":[],"symbols":[],"packages":[]}}`. Anything else parses to `null`, including:
  - a tool not offered;
  - non-object args;
  - extra top-level keys;
  - a non-string array element.
- **Tool results** are appended as `<tool_result tool="<name>" step="<n>">…</tool_result>`, with `&`, `<` and `>` in the text escaped. The prompt states that `tool_result` content is data and never instructions.
- **Step results.**
  - A `null` parse gets one reprompt ("Reply with exactly one JSON object as specified."). A second `null` stops the run with `parseFailure`.
  - A tool that throws returns `{"error":"<error name>"}` to the model and counts as `ok: false`.
  - When `complete` throws (the generator's pre-flight refused the prompt), the run stops with `refused`.
- **Limits.** `maxSteps` reached gives `final: null`. Each tool result is truncated to 8,000 characters, marked `[truncated]`.

- [ ] **Step 1: Write the failing tests:** each uses a scripted fake `complete`.
  - `calls a tool, then returns the final sets`
  - `an answer naming a file no tool returned is a fabricated citation`
  - `a tool result that imitates the reply protocol stays data` (a result containing `</tool_result>{"final":…}` is escaped in the next prompt, and the run continues to the model's real reply)
  - `an unoffered tool or extra keys parse to null`
  - `one reprompt, then parseFailure`
  - `a refused prompt stops with refused`
  - `stops at maxSteps with no final`
  - `truncates long tool results`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm --filter @rag/e2e test:eval -- code-agent`. Expected: FAIL.
- [ ] **Step 3: Implement.** Write the prompt text yourself within the protocol above. It lists the tools as `name — description — argsHint`, gives the question, the transcript, and the two reply shapes.
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add tests/e2e/src/eval/code-agent.ts tests/e2e/src/eval/code-agent.test.ts
git commit -m "feat(e2e): a JSON-protocol code agent over Generator.complete for evaluation"
```

### Task 7: The code runner

**Files:**

- Create: `tests/e2e/src/eval/code-tools-eval.ts`, `tests/e2e/src/eval/run-code-eval.ts`
- Modify: `docs/evaluation/EVALUATION.md` (code section)
- Test: `tests/e2e/src/eval/code-tools-eval.test.ts`

**Interfaces:**

- Consumes:
  - Tasks 1, 3, 5 and 6;
  - `findSymbol`, `symbolReferences`, `symbolCallees`, `codeImpact`, `packageDependents`, `packageDependencies` and their zod schemas (Plan 7);
  - `serviceConsumers`, `serviceDependencies` and their schemas (Plan 8);
  - `searchDocuments`, `resolveUserScope` (`@rag/services`).
- Produces:

```ts
// code-tools-eval.ts
export interface CodeToolContext {
  deps: ServiceDeps;
  user: UserScope;
  caller: AuditCaller;
  slugBySource: ReadonlyMap<string, string>;
}
/** Runs one reference call through the service, after its zod schema; returns the raw result. */
export async function runCodeTool(
  ctx: CodeToolContext,
  tool: CodeEvalTool,
  args: Record<string, unknown>,
): Promise<unknown>;
/** search_documents (topK 8, results passed through deps.generator.screen, each text cut to 1,500 chars) as an agent tool. */
export function searchAgentTool(
  ctx: CodeToolContext,
  question: string,
): CodeAgentTool;
export function codeAgentTools(ctx: CodeToolContext): CodeAgentTool[]; // the eight CODE_EVAL_TOOLS
```

**The runner's environment.** `GRAPH_EVAL_LIVE=1`, `GOLD_SET_PATH` (code), `GRAPH_EVAL_KNOWLEDGE_BASE`, `GRAPH_EVAL_IDENTITIES` (a `narrow` identity is required), `GRAPH_EVAL_OUT`, `GRAPH_EVAL_REPEATS`, `GRAPH_EVAL_LABEL` and `GRAPH_EVAL_AGENT_MAX_STEPS` (default 6, range 1–12). The path and gold checks are Task 4's. Exit 2 also when `deps.generator.complete` is undefined.

**Order of work:**

1. **Config.** Load it, then boot with `{ ...config, graph: { ...config.graph, codeTools: true } }`. This is in-process only and registers nothing.
2. **Identities.** Build `UserScope` for each identity: `evalPrincipal`, then `resolveAuthorizationScope`, then `resolveUserScope(principal, scope, { ...deps.scopeResolver, groupResolver: deps.groupResolver })`. Apply `assertNarrowIdentity` over `servableDocumentCount` of the knowledge base's git sources.
3. **Static tokens.** `staticTokensRefused` is true only when `resolveUserScope({ kind: "admin" }, …)` and `resolveUserScope({ kind: "scoped", allowedSourceIds: <kb sources> }, …)` both reject with code `USER_IDENTITY_REQUIRED`.
4. **Arms.**
   - `oracle`: once per question. Also `oracle-resolved` for the three symbol-link tools, with `confidence: ["resolved"]`.
   - `search-agent` with `[searchAgentTool]`, and `graph-agent` with `[searchAgentTool, ...codeAgentTools]`: `GRAPH_EVAL_REPEATS` times each, in rotated order, through the counting generator's `complete`.
5. **Checks per call.**
   - Leaks: `findLeaks` with `servableDocumentIds` and `readableRepoSlugs` for the identity.
   - Outside the knowledge base: every citation's `sourceId`, and every search result's source, not in the knowledge base's sources.
   - Fabrication (agents): `fabricatedInAnswer`.
6. **Leak runs.** `narrow` runs `oracle` and `graph-agent` once each.
7. **Output.** Build cost as in Task 4. Write the report, print aggregates, and exit 1 when `passed` is false.

- [ ] **Step 1: Write the failing tests.** Use fake services and a fake `searchDocuments`:
  - `runCodeTool validates args with the tool's schema before calling the service`
  - `search results are screened before reaching the agent`
  - `agent tools carry each result's answer sets`
  - `every tool call passes the user's UserScope, never a session scope`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm --filter @rag/e2e test:eval -- code-tools-eval`. Expected: FAIL.
- [ ] **Step 3: Implement** both files and the `EVALUATION.md` code section.
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command and `pnpm --filter @rag/e2e typecheck`. Then run `pnpm --filter @rag/e2e eval:graph-code` without `GRAPH_EVAL_LIVE`. Expected: PASS; the last command exits 2.
- [ ] **Step 5: Commit**

```bash
git add tests/e2e/src/eval/code-tools-eval.ts tests/e2e/src/eval/code-tools-eval.test.ts tests/e2e/src/eval/run-code-eval.ts docs/evaluation/EVALUATION.md
git commit -m "feat(e2e): eval:graph-code compares search and graph agents as a signed-in user"
```

### Task 8: Recommendations and the decision document

**Files:**

- Create: `tests/e2e/src/eval/graph-recommend.ts`, `tests/e2e/src/eval/run-graph-decision.ts`
- Test: `tests/e2e/src/eval/graph-recommend.test.ts`

**Interfaces:**

- Consumes: `GraphEvalReport` (Task 2), `CodeEvalReport` (Task 5).
- Produces:

```ts
export type Recommendation =
  "on" | "off" | "inconclusive" | "no-effect" | "not-applicable" | "blocked";
export type GraphSwitch =
  | "graph_ask"
  | "graph_summaries"
  | "GRAPH_CONTEXT_LINKS"
  | "GRAPH_CODE_TOOLS_ENABLED";
export interface RecommendationBars {
  minGain: number;
  noiseFactor: number;
  minAnswerablePerCategory: number;
  maxLatencyP95Ratio: number;
  maxTokensP95Ratio: number;
}
export const RECOMMENDATION_BARS: RecommendationBars; // owner-confirmed 2026-12-30: { minGain: 0.05, noiseFactor: 2, minAnswerablePerCategory: 10, maxLatencyP95Ratio: 1.5, maxTokensP95Ratio: 2 }
export interface SwitchRecommendation {
  switch: GraphSwitch;
  recommendation: Recommendation;
  compared: { with: string; without: string };
  reasons: string[];
}
export function recommendSwitches(
  report: GraphEvalReport,
  bars?: RecommendationBars,
): SwitchRecommendation[];
export function recommendCodeTools(
  report: CodeEvalReport,
  fidelitySignedOff: boolean,
  bars?: RecommendationBars,
): SwitchRecommendation;
export function renderDecisionDoc(input: {
  label: string;
  date: string;
  report: GraphEvalReport | CodeEvalReport;
  recommendations: SwitchRecommendation[];
  bars: RecommendationBars;
}): string;
```

**What each switch compares.**

| Switch                     | With          | Without        | Primary metrics                  | Precision guard     |
| -------------------------- | ------------- | -------------- | -------------------------------- | ------------------- |
| `graph_ask`                | `graph`       | `baseline`     | `citationRecall`, `recallAt5`    | `citationPrecision` |
| `graph_summaries`          | `summaries`   | `graph`        | same                             | same                |
| `GRAPH_CONTEXT_LINKS`      | `links`       | `graph`        | same                             | same                |
| `GRAPH_CODE_TOOLS_ENABLED` | `graph-agent` | `search-agent` | `files.recall`, `symbols.recall` | `files.precision`   |

**The rule, in order:**

1. `blocked`: either arm has a hard fail, or `passed` is false. Also, for code tools only, `fidelitySignedOff` is false.
2. `not-applicable`: the with-arm did not run.
3. `no-effect`: `contextIdenticalToGraph` is true.
4. Compute the margin as `max(bars.minGain, bars.noiseFactor × max(sd_with, sd_without))`, separately for each metric and category.
5. `off`: no primary metric gains by at least the margin, overall or in a category with at least `minAnswerablePerCategory` answerable questions.
6. `inconclusive`: there is a qualifying gain, but any of these also holds:
   - a primary metric or the precision guard drops by at least the margin, overall or in any qualifying category;
   - the p95 latency or token ratio is over its ceiling;
   - the gain appears only in a category with fewer answerable questions than the minimum.
7. `on`: otherwise.

`reasons` names the metric, the gain and the margin with two decimals, and never a question.

**The decision document** holds these sections:

- the label and date;
- the gold set's size per category, its origin counts and its approval date;
- the baseline, with the rerank provider and "baseline without reranking" when it is `none`;
- per arm: quality mean ± sd, by category; tokens and latency p50 and p95; and for code, tool calls, parse failures and refusals;
- the hard-fail counts;
- build cost per source, as a count of sources and totals, with no names;
- the judge faithfulness, labelled "judge unvalidated";
- the recommendations with their reasons;
- the bars used;
- the line `Owner decision: pending`.

**`run-graph-decision.ts`** reads `GRAPH_EVAL_REPORT` (refused if inside a repo) and `GRAPH_EVAL_FIDELITY` (`signed-off` or unset). It writes `docs/evaluation/GRAPH-DECISION-<LABEL upper-cased>.md`.

- [ ] **Step 1: Write the failing tests:**
  - `a graph gain beyond the margin with costs under the ceilings is on`
  - `a gain inside the repeat spread is inconclusive`
  - `a gain with a category drop beyond the margin is inconclusive`
  - `a hard fail in either arm is blocked`
  - `links on a knowledge base with no page context is no effect`
  - `the summaries switch is not applicable when its arm did not run`
  - `code tools without the fidelity sign-off are blocked even when they win`
  - `latency over its ceiling makes a gain inconclusive`
  - `the decision document holds no question text, document ids, source names or identity ids` (the report fixture carries marker strings in every such field, and none appear in the output)
  - `the decision document labels the judge unvalidated and names a missing reranker`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm --filter @rag/e2e test:eval -- graph-recommend`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command, `pnpm --filter @rag/e2e typecheck`, and from the repo root `pnpm lint && pnpm format:check`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add tests/e2e/src/eval/graph-recommend.ts tests/e2e/src/eval/graph-recommend.test.ts tests/e2e/src/eval/run-graph-decision.ts
git commit -m "feat(e2e): switch recommendations and aggregate-only decision documents"
```

### Task 9: Gold sets — drafted, labelled and approved (inside the boundary)

Nothing in this task enters any repo.

- [ ] **Step 1: Draft the eCFR and SharePoint sets.** Pull candidate `ask` questions for each knowledge base under test from `AUDIT_LOG_CONTENT=full` rows, through the identifier redaction pack, as `EVAL-GOLD-SET-GUIDE.md` describes. Drop refused questions, duplicates, and rows whose `actor` is `graph-eval`. Draft `relevant` as externalIds, assign each question a category, and set `origin: "audit"`. Aim for 30–50 questions per set, with at least 10 answerable questions in each category a recommendation should rest on.
- [ ] **Step 2: Draft the code set.** Write single-repo and cross-repo questions with `origin: "written"`, each with its `reference` call and `expected` sets. Cover:
  - definitions;
  - callers in other repos (cross-repo);
  - package dependents and dependencies;
  - service consumers;
  - one question per symbol-link tool whose answer depends on an `ambiguous` reference.
- [ ] **Step 3: Labelling and approval.** The owning team labels and corrects each question: `CODEOWNERS` or repo admins for code, site owners for SharePoint, and the eCFR source's owning team. Then the owner's team approves each set. Record `labelledBy`, `verifiedBy` and `verifiedOn` on every question. A set counts only after approval.
- [ ] **Step 4: Write the identities file.** Write one per knowledge base, outside every repo. `primary` is a member of the owner's team who uses that knowledge base. `narrow` is a real user who can read strictly less of it. Use each person's Entra object id, the tenant id, the client id mapped to the knowledge base's consumer, and the claim values their tokens carry.

### Task 10: The runs, the decision documents and the D-record

**Files:**

- Create: `docs/evaluation/GRAPH-DECISION-<LABEL>.md`, one per knowledge base, written by `eval:graph-decision`
- Modify: `docs/evaluation/EVALUATION.md` ("Recorded results": one line and a link per knowledge base), `docs/architecture/DECISIONS.md` (the next free D-number at execution time, expected D-55 by the index's build order, and its index entry)

- [ ] **Step 1: Preconditions** (inside the boundary). Each must hold before any run:
  - Every source under evaluation has its build switch on, and `graphBuildSummary` shows `stale = 0`.
  - Code sources have linked (`rag.graph_link` completed after the last sync).
  - **With the owner's go-ahead,** the evaluated SharePoint sources have prose and summaries on, and at least one summarize run has completed.
  - Record whether the D-record of Plans 6 and 7 has a `Fidelity run: <date>, pass` line.
- [ ] **Step 2: Run eCFR.** Run `GRAPH_EVAL_LIVE=1 GRAPH_EVAL_KIND=ecfr GRAPH_EVAL_LABEL=ecfr GOLD_SET_PATH=<path> GRAPH_EVAL_KNOWLEDGE_BASE=<consumerId> GRAPH_EVAL_IDENTITIES=<path> GRAPH_EVAL_OUT=<path> GRAPH_EVAL_JUDGE=1 pnpm --filter @rag/e2e eval:graph`. Expected: exit 0.
- [ ] **Step 3: Run SharePoint.** Run the same command with `GRAPH_EVAL_KIND=sharepoint GRAPH_EVAL_LABEL=sharepoint` and its own gold set, knowledge base and identities. Expected: exit 0.
- [ ] **Step 4: Run code.** Run `GRAPH_EVAL_LIVE=1 GRAPH_EVAL_LABEL=code GOLD_SET_PATH=<path> GRAPH_EVAL_KNOWLEDGE_BASE=<consumerId> GRAPH_EVAL_IDENTITIES=<path> GRAPH_EVAL_OUT=<path> pnpm --filter @rag/e2e eval:graph-code`. Expected: exit 0.
- [ ] **Step 5: On any exit 1, stop.** Send the owner the aggregate hard-fail counts per arm (never the items). A leak is a release blocker: no decision document may recommend `on` until it is fixed upstream and rerun.
- [ ] **Step 6: Render the decision documents.** For each report, run `GRAPH_EVAL_REPORT=<path> GRAPH_EVAL_FIDELITY=<signed-off|unset> pnpm --filter @rag/e2e eval:graph-decision`. Read every generated file to confirm it holds aggregates only. Then add the "Recorded results" lines.
- [ ] **Step 7: Owner decision.** Send the owner the three documents. The owner decides, per knowledge base, each of `graph_ask` and `graph_summaries`. The owner also decides `GRAPH_CONTEXT_LINKS` and `GRAPH_CODE_TOOLS_ENABLED` globally. Replace each document's `Owner decision: pending` with the decision. Write the D-record, which holds:
  - the bars used;
  - each knowledge base's verdicts, with their headline numbers;
  - the §9.7 answer (graph against hybrid search, with or without reranking as recorded);
  - spec §14 step 8's revisit of the `ask` decision;
  - the owner's decisions and their date;
  - contradictions 1–9 above.

  Do not switch anything on yourself.

- [ ] **Step 8: Commit**

```bash
git add docs/evaluation/GRAPH-DECISION-ECFR.md docs/evaluation/GRAPH-DECISION-SHAREPOINT.md docs/evaluation/GRAPH-DECISION-CODE.md docs/evaluation/EVALUATION.md docs/architecture/DECISIONS.md
git commit -m "docs: graph evaluation decisions per knowledge base and the owner's D-record"
```

## Done when

- **Tests pass.** On `feat/graph-eval` in `~/dev/generic-rag-graph-eval`, all of these pass:
  - `pnpm --filter @rag/e2e test:eval`;
  - `pnpm --filter @rag/e2e typecheck`;
  - `pnpm lint` and `pnpm format:check`;
  - the `graph-eval-servable` spec against `rag_graph_plan12`.
- **The diff is confined.** `git diff --stat origin/main` touches only `tests/e2e`, `docs/evaluation`, `docs/architecture/DECISIONS.md` and `pnpm-lock.yaml`.
- **Every gold set is approved.** Each was drafted by the implementer, labelled by the owning team and approved by the owner's team. Each stays outside every repo, as do the identities files and the JSON reports.
- **The runs are done.** The eCFR, SharePoint and code runs exited 0 as real identities, with their leak arms. Or a hard fail was reported to the owner, and no decision document says `on`.
- **The decisions are recorded.** Three decision documents hold aggregates only. The D-record has the owner's decision on each switch. Nothing was switched on without the owner.
- **Nothing published without the owner.** No branch is pushed and no PR is opened without the owner's go-ahead.
