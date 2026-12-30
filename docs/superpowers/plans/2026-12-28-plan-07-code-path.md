# Plan 7: The code path — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the code graph from git sources and expose it to coding agents. That means:

- a code builder and a manifest builder;
- the `rag.graph_link` job, with reference resolution within each repo and, through published packages, across repos, plus the eCFR `uses_term` edges Plan 2 deferred;
- six code tools that act only as the signed-in user and stay off until Plan 6's fidelity tests pass, plus a generic `graph_neighbors` that reaches git sources only for such a user;
- the new graph indexes in the boot-time index check.

**Architecture:** The engine (`~/dev/graphrag`) moves to the next free minor version (0.5.0 in this plan's text) and gains five things:

- **Parser types generated from the OpenAPI document** (spec §12). The engine keeps a copy of the parser's `openapi.json`.
- **A code builder.** It turns Plan 5's `CodeStructure` into repo, file and symbol nodes with `contains` and `defines` edges.
- **A manifest builder.** It turns `package.json`, `pom.xml`, `*.csproj`, `go.mod`, `requirements*.txt` and `pyproject.toml` into repo `publishes` and `depends_on` package edges.
- **Link facts.** A builder may emit a compact, per-document record of what a later cross-document pass needs. Facts are written in the same transaction as the document's graph.
- **Source linkers.** A linker reads every fact of one source, builds an index, and returns edge-only "link graphs" per document. Plan 7 ships four: the code linker (resolution within the repo), the package-exports linker (each published package's export table), the cross-repo linker (references into packages other repos publish) and the eCFR term linker (`uses_term`).

generic-rag makes the following changes:

- **The parser.** `/parse` returns the manifest formats byte for byte, like Plan 5's code files, so manifest line numbers are exact. This is gated by `pnpm eval`.
- **Storage.** One migration adds `graph_link_facts`, `graph_link_writes`, `graph_link_state`, `graph_package_exports` and a name index on home evidence. Every new index joins `REQUIRED_GRAPH_INDEXES`.
- **Extract.** The extract job asks the parser's `/code-structure` for git files in a code language, and passes the result to the builders.
- **Jobs.** Two new pg-boss jobs. `rag.graph_link` runs per source after every reconcile: it waits for extraction to settle, skips work when nothing changed, and rewrites only the documents whose links changed. `rag.graph_orphans` is one corpus-wide cleanup job; it then re-links every source whose declared packages' export tables changed.
- **Tools.** Seven tools, each with an MCP tool, an `@rag/services` function and an API route: `find_symbol`, `symbol_references`, `symbol_callees`, `code_impact`, `package_dependents`, `package_dependencies` and `graph_neighbors`. The six code tools call `requireUserScope` first and register only when `GRAPH_CODE_TOOLS_ENABLED=true`.

Every read still goes through `@rag/db` `graph-visibility.ts`.

**Not in this plan:**

- Service-call links (Plan 8): deploy manifests and the `calls_host`, `calls_service` and `uses_queue` edges from string literals. Plan 8 gets an exact extension point ("Interfaces Plan 8 builds on").
- Cross-repo resolution for Java and C# (their imports don't name a package), npm subpath imports, default imports and name-only matches. Those references stay at the `package:` node.
- TypeScript `paths` aliases, Python namespace-package tricks, Java and C# re-exports, and dynamic imports. They resolve as name-only matches (`ambiguous`) or not at all.
- `rag.graph_summarize`, prose and connector-metadata builders (Plans 9 and 10).
- The full per-knowledge-base evaluation (Plan 12).
- Running Plan 6's live fidelity suite. It needs real GitHub and Azure DevOps. The owner's team runs it, and a recorded result line in the decision record is the sign-off for turning on `GRAPH_CODE_TOOLS_ENABLED` (Task 24).

**Tech Stack:** TypeScript 5.9.3, Node ≥22.12, pnpm 9.12.0, Vitest 4.1.12, Drizzle ORM 0.45 with hand-written SQL migrations, Postgres 16 (`pgvector/pgvector:pg16` locally), pg-boss 12.41, openapi-typescript 7 (engine devDependency, already used at the generic-rag root), Python 3 and FastAPI in `services/parser-py`.

**Spec:** `docs/superpowers/specs/2026-12-28-graphrag-design.md`: §4 (redacted text only), §7 (keys, evidence, orphans), §8 (code and manifest builders, reference resolution), §9.3 (`rag.graph_link`), §10 (cross-repo visibility), §11 (tools), §12 (types from OpenAPI), §13 (leak test with static and admin static tokens), §14 step 4, §16. Upstream plans: Plan 2 (engine 0.2.0, extract and reconcile, `cfr_references`), Plan 4 (`requireUserScope`, `resolveUserScope`), Plan 5 (the `/code-structure` contract and the verbatim code route), Plan 6 ("Interfaces Plan 7 builds on"). Plan index: `docs/superpowers/plans/2026-12-28-graphrag-plan-index.md`.

## Global Constraints

- **Dependency order.** Plan 3 must merge before Plan 6. Plans 2, 4 and 5 are independent of each other. This plan starts after Plans 2, 4, 5 and 6 are merged on generic-rag `origin/main`:
  - **Part A** (engine) needs only an engine branch at or above Plan 2's 0.2.0 (branch from the highest packed one; see "Engine branch") and Plan 5's committed `services/parser-py/openapi.json`. It may start as soon as Plan 2's Part A is done, taking `openapi.json` from Plan 5's branch if Plan 5 is unmerged; the v1 contract is fixed.
  - **Part B** needs Plans 2, 5 and 6 merged (and so Plan 3).
  - **Part C** also needs Plan 4 merged.
  - **Plan 9** (connector-metadata builders) is not a prerequisite, but it touches the same interfaces. If it merges first, use its interfaces as it defines them: `BuilderInput.sourceId` is required (every `BuilderInput` literal in this plan's tests carries it), `toBuilderInput` already passes it, `NODE_KINDS` and `EDGE_KINDS` include `tag` and `tagged`, and Plan 2's graph-context planner takes its edge and start kinds from `GRAPH_CONTEXT_LINKS`. If Plan 7 merges first, Plan 9 rebases onto it.
- **Rebase rule.** If an upstream plan merges after the worktree was made:
  1. run `git fetch origin && git rebase origin/main`;
  2. renumber this plan's migration (file name, journal entry and its `migration-guard.test.ts` case, together);
  3. re-check the D-number and the engine version against what has landed.

  Whichever of two branches with a migration merges second renumbers.

- **Engine branch.** In `~/dev/graphrag`, branch `feat/engine-code` from the engine branch that holds the highest packed version at execution time (by the index's build order, Plan 10's `feat/engine-prose` at 0.4.0; use Plan 9's `feat/engine-metadata` or Plan 2's `feat/engine-ecfr` if that is the highest packed):

  ```bash
  git -C ~/dev/graphrag switch -c feat/engine-code feat/engine-prose   # or the highest packed engine branch
  ```

  The engine has no remote. Every Part A path is relative to `~/dev/graphrag`.

- **generic-rag worktree.** Branch `feat/graph-code` in a new worktree `~/dev/generic-rag-graph-code`, based on `origin/main`. Never touch the `~/dev/generic-rag` checkout; another session holds it.

  ```bash
  git -C ~/dev/generic-rag-graph fetch origin
  git -C ~/dev/generic-rag-graph worktree add ../generic-rag-graph-code -b feat/graph-code origin/main
  ```

  Every Part B and Part C path is relative to `~/dev/generic-rag-graph-code`. On a fresh worktree, run `pnpm install && pnpm -r build` before any test.

- **Read first.** The root `AGENTS.md`, `docs/agents/*.md`, and the `AGENTS.md` of each package a task touches: `packages/db`, `packages/graph`, `packages/ingestion`, `packages/services`, `apps/worker`, `apps/mcp`, `apps/api` and `services/parser-py`.
- **Database access only through `@rag/db`.** `@rag/db` must not import `@graphrag/engine`. All permission SQL is composed from `graph-visibility.ts` (`servableDocumentFilter`, `visibleEvidenceFrom`, `visibleNodeExists`, `visibleEdgeCondition`). A new read must not restate a filter. The link job's reads are system reads, like extract's: they never serve a caller.
- **Migrations.** Add one forward-only, hand-written migration, `packages/db/drizzle/00NN_graph_code.sql`.
  - `packages/db/src/migration-guard.test.ts` requires contiguous numbering (tag = idx + 1). Take the next number after the base journal tail. By the index's build order Plans 2, 3, 6 and 10 add `0035` to `0038` first, so this one is expected to be idx 38, `0039_graph_code`; verify at execution time.
  - `when` must be strictly greater than the tail's (by build order Plan 10 takes 1815000000000; use 1816000000000 unless taken).
  - The migration uses no enum: the new `kind` columns are `text` with `CHECK` constraints, so nothing new is used in the batch that adds it.
- **Decision record.** Take the next free `D-<nn>` in `docs/architecture/DECISIONS.md` at execution time. By the index's build order (2, 3, 4, 5, 6, 11, 9, 10, 7, 8, 12) the records before this one are D-46 to D-52, so expect D-53.
- **Engine changes are breaking for `@rag/graph`.** Bump the engine to the next free minor at execution time. By the index's build order Plans 2, 9 and 10 take 0.2.0, 0.3.0 and 0.4.0 first, so this plan expects 0.5.0 and writes it throughout (Plan 8 expects 0.6.0); substitute the version taken, and branch Part A from the engine branch that holds the version below it. In the same change:
  - re-run `pnpm pack:vendor`;
  - replace `packages/graph/vendor/graphrag-engine-*.tgz` and the `@graphrag/engine` dependency path;
  - run `pnpm install`, which updates `pnpm-lock.yaml`;
  - record the tarball's sha256 in `packages/graph/AGENTS.md`.
- **Test database.** Create it once: `psql postgres://rag:rag@localhost:5432/postgres -c 'CREATE DATABASE rag_graph_plan07'`. Run with `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan07`. Live tests create and drop their own child databases from it, as `graph-test-db.ts` does. Never use the shared `rag` database. Tests never call real GitHub, Azure DevOps or any network service; the parser is faked except in `services/parser-py`'s own tests.
- **800-line hard cap per file** (pre-commit hook). These files are near it:
  - `packages/core/src/config-schema.ts` and `packages/core/src/config.ts`: no new lines; `GRAPH_CODE_TOOLS_ENABLED` goes in Plan 2's `graph-env.ts`.
  - `packages/runtime/src/index.ts`: not touched.
  - `packages/ingestion/src/pipeline.ts`: not touched.
  - `apps/mcp/src/server.ts`: one call to `registerCodeTools`, which lives in its own file.
- **Tests.** Colocated; DB tests are `*.live.test.ts`, skipped without `TEST_DATABASE_URL`.
- **Permission tests.** Every "can see" assertion is paired with an identity that sees nothing. A forbidden item looks exactly like a missing one: reads return `null` or empty, never an error.
- **No document content, node keys, symbol names or paths in logs.** Log ids, counts and error names only. Use pino, never `console.*`. Don't create or edit lint or formatter configs; a hook blocks them. Don't edit `.env`. `env.example` is documentation: edit it, and if a hook blocks the edit, stop and tell the owner.
- **The off state is unchanged.**
  - When `GRAPH_ENABLED=false`: no graph job runs, no graph tool or route is registered, `ask` makes no graph read.
  - When `GRAPH_CODE_TOOLS_ENABLED=false` (the default): the six code tools and their routes are not registered, and `graph_neighbors` never reaches a `git` source.
  - When a git source's build switch is off: nothing is built or linked for it, and every graph read ignores it.
  - **The one approved exception is Task 11.** The manifest formats now come back from `/parse` byte for byte, for every connector. It ships only if `pnpm eval` shows ordinary answers are no worse.
- **Retrieval-affecting changes.** Task 11 needs `pnpm eval` before and after, both recorded in its commit body (root `AGENTS.md`).
- **Commits.** Conventional format with scopes (`feat(db):`, `test(services):`, …), staging files by name. No attribution lines in commit messages.

## Settled here (spec §16, my calls)

- **Tool names and arguments** (within §11). Every code tool takes an optional `repo` (a source id, as Plan 6 defines it) and returns citations with repo, path, line range, commit SHA and confidence, plus each cited source's last-synced time and a `truncated` flag.

  | Tool                   | Arguments                                                                                                                                       | Answers                                                                             |
  | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
  | `find_symbol`          | `name` (1–256), `kind?` (one of Plan 5's definition kinds), `repo?`, `limit?` 1–100 (20)                                                        | Where a symbol is defined                                                           |
  | `symbol_references`    | `symbol` (a symbol key) or `name` + `path?`; `edges?` (`calls`, `references`); `confidence?`; `repo?`; `crossRepo?` (true); `limit?` 1–200 (50) | What calls or uses it, in every repo the caller can read                            |
  | `symbol_callees`       | same as `symbol_references`                                                                                                                     | What it calls or uses, including external packages                                  |
  | `code_impact`          | same, plus `maxHops?` 1–3 (2); `confidence?` defaults to `["resolved"]`                                                                         | What transitively calls or uses it, across readable repos (what a change may break) |
  | `package_dependents`   | `package` (1–512), `ecosystem?` (`npm`, `pypi`, `go`, `maven`, `nuget`), `repo?`, `limit?` 1–200 (50)                                           | Which repos depend on a package, with version ranges, and which publish it          |
  | `package_dependencies` | `repo` (required), `ecosystem?`, `limit?` 1–500 (200)                                                                                           | What a repo depends on, and which visible repos publish each package                |
  | `graph_neighbors`      | `node` `{ kind, key }`, `edgeKinds?`, `direction?` (`both`), `maxHops?` 1–3 (1), `sourceIds?`, `limit?` 1–500 (100)                             | A generic neighbourhood of any node                                                 |

- **Resolving a symbol argument.** `symbol` is a key that `find_symbol` returned. With `name` instead, the tool runs `find_symbol` and uses the single visible match. Several matches return `{ found: false, candidates }` (at most 20) and read nothing further, so the agent picks one.
- **The code-tools switch** is `GRAPH_CODE_TOOLS_ENABLED` (default `false`), read into `config.graph.codeTools`. The six code tools and their routes register only when it and `GRAPH_ENABLED` are both on. The owner's team runs Plan 6's live fidelity suite. A recorded result line in the decision record is the sign-off for turning on `GRAPH_CODE_TOOLS_ENABLED` (Task 24).
- **`graph_neighbors` serves every caller but reaches `git` sources only for a user.** For a static token, an admin static token or any caller without a user identity, or whenever code tools are off, the built sources it reads exclude `git` sources. For a user (`resolveUserScope` succeeds) with code tools on, it reads them through `UserScope.scope`. The rule lives in one helper, `graphReadableSources` (Task 19), which Plan 2's `cfr_references` also uses.
  - **Why `graph_neighbors` is not simply a seventh code tool** (Plan 9 handoff). It is also the only reader of Plan 9's `document`, `folder` and `tag` nodes and `links_to`, `contains` and `tagged` edges, and of eCFR's graph. Those sources are already readable by static tokens through search and `cfr_references`. Gating the whole tool behind a user identity would take them away from API keys and buy no protection. What needs Plan 4's identity rule is code-repo structure, and that is exactly what the `git` exclusion withholds. So a page, folder or tag in a `git-markdown` source is reachable by any caller who can read it; the same in a Plan 6 `git` source only by a signed-in user with code tools on.
  - **Graph context in `ask` and `graph_answer` is not narrowed.** It adds passages of documents the caller can already retrieve, and it follows only `cites` and, with Plan 9's `GRAPH_CONTEXT_LINKS`, page `links_to`, never code edges. So Plan 9's page links work for markdown in `git` sources too.
- **Markdown in a git repo is one node: Plan 9's `document:` node, not a `file:` node** (my call, Plan 9 handoff).
  - **Who builds what.** The builders are chosen by content and their `appliesTo` are disjoint:
    - the code builder applies only when the parser returned a `CodeStructure`, which happens only for Plan 5's seven code languages (never `.md`, `.markdown` or `.mdx`);
    - the manifest builder applies only to the manifest file names in `manifestFormat`;
    - Plan 9's `pages` builder applies only to `text/markdown` with a page path.

    A git document therefore gets a `file:` node (code or manifest) or a `document:` node (page), never both, and the builders never write evidence for one document twice.

  - **Why `document:` for pages.** Pages are documentation, not code. Plan 9 already keys them by source and path and links them to each other. A second `file:` node for the same page would split its links from its repo.
  - **How the two meet.** Nothing in Plan 7 links a page to code. Plan 9 skips links from pages to non-page files, and a code symbol never references a page. A `README.md` and `src/index.ts` in one repo are joined only by sharing the repo's source, which every tool's `repo` argument already filters on. A later plan can add page-to-file links if the owner wants them.
  - **Keys.** Code keys use the repo slug (`file:<slug>:<path>`, Plan 1's keys) and page keys use the source id (`document:<sourceId>:<path>`, Plan 9). One repo is one source (Plan 6), so both are per repo. If an admin adds the same repo twice as two sources, the two share `file:` and `symbol:` nodes. That is still safe: each piece of evidence stays tied to its own document.
- **Manifest line fidelity: extend the verbatim route, don't parse stored bytes.** Stored raw bytes are unredacted (spec §4), so builders must not read them. MarkItDown strips leading and trailing whitespace (`(result.text_content or "").strip()` in `app/parsing.py`), which shifts every line of a manifest that starts with a blank line or a comment block. So `/parse` returns the manifest formats byte for byte, with `metadata.parser: "text"` and no `codeLayout`. They are matched by file name: `package.json`, `pom.xml`, `go.mod`, `pyproject.toml`, `requirements*.txt`, `*.csproj`, `*.fsproj`, `*.vbproj`, `Directory.Packages.props` and `Directory.Build.props`. Plan 8 extends the same list for deploy manifests, and adds a content check for Kubernetes YAML and ARM JSON. Cost: these files change for every connector, so the change is gated by `pnpm eval` (Task 11).
- **Engine types from OpenAPI** (spec §12; Plan 5 and Plan 11 deferred this here). The engine keeps a verbatim copy of the parser's `openapi.json` at `parser/openapi.json`, with its sha256 in the engine's `CLAUDE.md`. `pnpm gen:parser-types` generates `src/parser-types.generated.ts` with openapi-typescript. `@rag/graph` holds a compile-time guard that `@rag/core`'s `CodeStructure` is assignable to the engine's, so the two copies can't drift silently. After Plan 11, the copy comes from the `rag-parser` release's `openapi.json`.
- **The extractor version is pinned in the engine.** `CODE_EXTRACTOR_VERSION = 2`, Plan 5's version once its U1 change (literal context, below) has landed. A `CodeStructure` with another `extractorVersion` is a transient error: the extract job retries, and the document stays stale until parser and engine agree. Bumping the pin also bumps `CODE_BUILDER_VERSION`, so every code document rebuilds. Rollout order: parser first.
- **Literal context (Plan 8's U1): code facts version 2.** Plan 5 (Task 11) adds `callee`, `argIndex` and `key` (each nullable; Python `arg_index`) to `CodeLiteral`, raising `extractorVersion` to 2 with `schemaVersion` still 1. `callee` is the full dotted callee text, such as `client.send`. The code builder copies them into each `LiteralTuple`, which grows from 3 to 6 elements, and writes `CodeLinkFacts.version: 2`. Plan 7 links nothing from literals; Plan 8 reads the context for queue links.
  - **If U1 has not landed in Plan 5 when Task 3 runs,** ship Task 3 with `CODE_EXTRACTOR_VERSION = 1` and version-1 facts (3-element literals). Then apply U1 as one follow-up commit: pin 2, `CODE_BUILDER_VERSION` 2, version-2 facts.
  - **Stored version-1 facts.** The builder version bump changes `GRAPH_BUILD_VERSION`, so every code document goes stale and rebuilds once, and the rebuild replaces its facts with version 2. The link job defers while its source has stale documents, so links settle on the rebuilt facts. Until then, readers accept both versions: `validateLinkFacts` takes version 1 with 3-element literals and version 2 with 6-element literals. `code-link` and `code-xrepo` read only `defs`, `imports` and `refs`, which are the same in both. Plan 8's queue branch reads version 2 only.
- **Package nodes and ecosystems.** `package:<ecosystem>:<normalized name>`, with ecosystems `npm`, `pypi`, `go`, `maven` and `nuget`. Normalization (`normalizePackageName`):
  - npm: lower-cased;
  - pypi: PEP 503 (lower-cased, runs of `-`, `_` and `.` become `-`);
  - go: the module path unchanged;
  - maven: `groupId:artifactId` unchanged;
  - nuget: lower-cased.
- **Confidence on code edges.**
  - `resolved`: the reference is bound by lexical scope, by `this`/`self` inside a class, or by an import that resolves to an in-repo file defining the name.
  - `ambiguous`: name-only, with 1–5 in-repo candidates. Each candidate gets its own edge, and the evidence detail carries `candidates` (the count).
  - `unresolved`: the reference is bound to an import of a package the repo's manifests declare. The edge goes to the `package:` node, and the evidence detail carries `name`. This edge is written whether or not the cross-repo linker also resolves the reference.
  - A reference with no binding and either no candidate or more than 5 is not stored; the linker counts it as `dropped`.
- **Cross-repo symbol resolution** (the owner approved it on 2026-12-30; the spec says "within the repo"). A call in repo A to a function imported from package `X`, which repo B publishes, gets an edge to B's definition.
  - **Two linkers, two stages.**
    - `package-exports` runs in B's own link run. For each manifest that publishes, it computes the package's export table from B's own facts and stores it in `graph_package_exports`, keyed by the manifest's document. It writes no edges. Export tables are system data: no tool, route or result returns them.
    - `code-xrepo` runs in A's link run. It takes each reference that `code-link`'s rules bind to a package import, looks the imported name up in that package's export tables from other built sources, and writes `calls` or `references` edges from A's symbol or file to B's symbol. The evidence is in A's file: `builder: "code-xrepo"`, `detail: { via: "package", name }`, where `name` is the imported name as A wrote it. Nothing from B is copied into it.
    - `code-link` never reads another source. A's `unresolved` edge to the `package:` node is written exactly as before.
  - **Finding B's definition.**
    1. **The package.** The binding gives the ecosystem and the normalized name. The candidates are the export tables with that `(ecosystem, name)` from other built sources' active, unquarantined manifests (`listDeclaredPackageExports`). A table whose `repo` slug is A's own (the same repo added twice as two sources) is skipped.
    2. **The version.** A's range comes from the manifest whose root is the nearest ancestor of A's file; equally near manifests that disagree make it unknown. B's version is its manifest's published version (`ManifestLinkFacts.publishedVersion`). `satisfiesRange` evaluates npm ranges (exact, `^`, `~`, `x` and `*`, comparators, hyphen ranges, `||`) and PEP 440 specifiers (`==`, `!=`, `<`, `<=`, `>`, `>=`, `~=`, `==X.*`, comma-joined). It returns `null` for any other syntax, for Go (a go.mod declares no version of its own), and when either side is missing.
    3. **The export path.** A table maps an exported name and a subpath to symbol keys:
       - npm: the entry files. Each `entries` path is tried as written; then with `.ts`, `.tsx` or `.d.ts` in place of `.js`, `.cjs` or `.mjs`; then with a leading `dist/`, `lib/`, `build/` or `out/` under the manifest root replaced by `src/`. With no entry that resolves: `<root>/src/index.*`, then `<root>/index.*`. Subpath `""` only.
       - pypi: the import package `<root>/src/<m>/` or `<root>/<m>/`, or the module `<m>.py`, where `<m>` is the normalized name with `-` as `_`. `__init__.py` is subpath `""`; every other module is its dotted path below the package.
       - go: every package directory under the go.mod root, with its path relative to the root as the subpath. Only names that start with an upper-case letter.
       - maven and nuget: no table, because Java and C# imports don't name a package.

       An entry file exports its top-level definitions. For TypeScript, JavaScript and Python, names it imports from in-repo files count too (a wildcard import counts every top-level definition of its target), followed up to 3 files deep, skipping cycles. A compiling A imports only names B really exports, so this over-approximation gives no false match for a name A uses. A table holds at most `MAX_PACKAGE_EXPORTS` (20,000) rows, then sets `truncated`.

    4. **The name.** A named import looks up the import's `name` (not its alias). A reference through a whole-module or namespace import looks up the reference's own name. Go and Python look it up at the import's subpath. Default imports, bare wildcard imports and name-only matches never cross repos.
  - **Confidence, per publisher.** `resolved` when the version check passes and the name maps to exactly one symbol in that publisher's table; `ambiguous` when the check returns `null`, or the name maps to 2–5 symbols there (one edge each); no edge when the check fails, the name is absent, or it maps to more than 5 symbols.
  - **The independence rule.** Whether `code-xrepo` writes an edge to one of B's symbols, and its confidence and detail, depend only on A's facts and B's table, never on another publisher. Two repos that publish the same package name are judged separately: each gets its own edges, and there is no count or cap across publishers. So a reader who sees B but not C gets exactly what they would get if C did not exist.
  - **Visibility.** Plan 1's rules decide it. The edge's only evidence is in A's file, and its endpoint is B's symbol, whose evidence is only in B. So it is visible only to a caller who reads both. A caller who reads A but not B sees A's `package:` edge exactly as if B did not exist; one who reads B but not A sees nothing of A.
  - **How a change in B re-links A.**
    1. B's sync reconciles, and the reconcile enqueues B's link run, as for any source.
    2. `package-exports` recomputes B's tables. A table is rewritten only when its hash changes, so a change that keeps the surface writes nothing.
    3. Every link run ends by enqueuing `rag.graph_orphans`. After deleting orphans, that job runs the **exports sweep**: each built source with code facts whose declared-exports digest (over the tables of the packages its manifests declare, from other built sources) differs from the digest its last link run recorded gets `rag.graph_link` with reason `package-exports`.
    4. A's run folds that digest into its fingerprint, so it isn't skipped, and `code-xrepo` rewrites only the files whose link hash changed.

    De-duplication: unchanged tables are not rewritten; a source that declares none of the changed packages keeps its digest and is not enqueued; the per-source `stately` singleton coalesces repeats; per-document link hashes skip unchanged writes. The sweep converges: A's run records the digest it read before paging, and a run triggered by other sources' tables never changes the source's own tables, so two repos that depend on each other don't re-link each other forever.

  - **Rename, delete and re-publish in B.** A renamed or deleted definition loses its evidence at B's re-extract, so A's edge to it is invisible to everyone at once (its endpoint fails `visibleNodeExists`). The sweep then re-links A, which drops the evidence, and `rag.graph_orphans` removes the edge and the node. A re-published version is a manifest change: the table carries the version, so it changes, the sweep re-links A, and the version rule decides again.
  - **Tools.** `symbol_references`, `symbol_callees` and `code_impact` read links in every git source the caller can read. `repo` narrows only where the target is looked up; `crossRepo: false` keeps the link read in the target's own source. Each link says whether its other end is in another repo.
- **pg-boss settings.**

  | Job                 | Policy    | Singleton key           | Retries                    | Expiry | Worker            |
  | ------------------- | --------- | ----------------------- | -------------------------- | ------ | ----------------- |
  | `rag.graph_link`    | `stately` | `graph-link:<sourceId>` | 2, delay 60 s with backoff | 3600 s | batch 1, serially |
  | `rag.graph_orphans` | `stately` | `graph-orphans`         | 2, delay 60 s with backoff | 1800 s | batch 1           |

  Both keep completed jobs for 24 h, like the other queues. The link job defers itself by 60 s while the source has stale documents, at most 30 times, then links anyway and logs `graph.link.stale_proceeded`.

- **Table names.** `graph_link_facts`, `graph_link_writes`, `graph_link_state`, `graph_package_exports` (index `graph_package_exports_name_idx`); index `graph_evidence_home_name_idx` on `(builder, lower(detail->>'name')) WHERE home AND detail ? 'name'`.
- **Audit endpoints.** `find_symbol`, `symbol_references`, `symbol_callees`, `code_impact`, `package_dependents`, `package_dependencies` and `graph_neighbors`, written through Plan 2's `recordGraphReadAudit` with a canonical query string.

## Deviations from the spec text (flagged for the owner)

1. **Orphan cleanup is its own corpus-wide job.** §7 says orphan cleanup "runs in `rag.graph_link`"; §9.3 says `rag.graph_link` is "de-duplicated across the whole corpus". Here `rag.graph_link` is per source (singleton per source), and at its end it enqueues one corpus-wide `rag.graph_orphans` job (singleton key `graph-orphans`). So cleanup is triggered by linking, as §7 intends, but runs once for the corpus instead of once per source.
2. **Package links are joined at read time, not materialized.** §9.3 gives "a dependency on `package:npm:X` to the repo that publishes `X`" as the cross-source example. Repo A's manifest writes A `depends_on` `package:npm:X`; repo B's manifest writes B `publishes` the same node. `package_dependents` and `package_dependencies` join the two through that shared node at read time. Nothing has to be re-linked when B stops publishing `X`, and A's evidence never asserts anything about B. The visibility rule of §10 falls out of Plan 1's `visibleEdgeCondition`: a caller sees B's `publishes` edge only if they can see B's manifest.
3. **Symbol references cross repos through published packages** (owner-approved on 2026-12-30). §8 resolves references "within the repo", and §11 scopes `symbol_references` to the repo. Here a reference bound to a package import also resolves to the definition in the repo that publishes the package, for a caller who can read both repos ("Settled here"). The `package:` edge is still written, so a caller who can't read the publisher gets what the spec describes.
4. **The extract trigger stays Plan 2's.** Plan 2's deviation 1 (reconcile after sync instead of `ingestOne`) carries over. `rag.graph_link` is enqueued at the end of every reconcile.

## Review Focus

1. **Cross-repo leak.** A user who can read repo A but not repo B gets nothing from B through any code tool: no symbol, no citation, no package publisher, no neighbour, and identical answers for a hidden key and a missing one. Tests: Task 24, `alice's answers are identical with and without repo B`, `dave, who reads B only, sees no caller in A`; Task 15, `a publishes edge is hidden when the publisher's manifest is hidden`.
2. **Static tokens.** A static token and an admin static token calling a code tool get `USER_IDENTITY_REQUIRED`, never an empty result and never another user's data. Tests: Task 22, `a static token and an admin static token get USER_IDENTITY_REQUIRED from every code tool`; Task 23, `code routes answer 403 USER_IDENTITY_REQUIRED for static tokens`.
3. **An admin user is filtered by their own principals.** Test: Task 24, `an admin user sees only the repos their own principals can read`.
4. **`graph_neighbors` never reaches a git source for a non-user caller, or with code tools off.** Tests: Task 21, `graph_neighbors excludes git sources for a static token`, `graph_neighbors excludes git sources when code tools are off`.
5. **The code tools are off by default.** Test: Task 22, `code tools are registered only when GRAPH_ENABLED and GRAPH_CODE_TOOLS_ENABLED are both on`, both ways.
6. **Re-extracting a file must not leave it without links.** Extract replaces all of a document's evidence, including link evidence. The link job must rewrite that document's links even though its computed links are unchanged. Test: Task 13, `a full document replace clears the document's link writes`; Task 18, `a re-extracted file gets its link evidence back`.
7. **A rename in one file updates references in the others** (§8). Test: Task 18, `renaming a definition re-links its callers in other files`.
8. **A file changes while the link job runs.** The job must not write links computed from the old facts. Test: Task 13, `replaceDocumentLinkRows skips a document whose facts changed`.
9. **A link points at a node that vanished** (orphan cleanup, a deleted file). The write drops that edge and still commits. Test: Task 13, `a link whose endpoint is gone is dropped, and the rest are written`.
10. **The link job runs before extraction settles.** It defers while documents are stale, then proceeds after the cap. Tests: Task 18, `defers while the source has stale documents`, `links anyway after 30 deferrals`.
11. **Nothing changed.** A second link run for the same facts and link version writes nothing. Test: Task 18, `an unchanged source is skipped by its fingerprint`.
12. **Ambiguity is bounded.** A name-only match with more than 5 candidates is not stored; a match with 1–5 is `ambiguous`, never `resolved`. Test: Task 8, `name-only matches are ambiguous up to five candidates and dropped above`.
13. **Line numbers.** Manifest dependency lines are exact after a leading blank line or comment. Tests: Task 11, `test_a_manifest_with_leading_blank_lines_comes_back_byte_for_byte`; Task 5, `dependency evidence points at the dependency's own line`.
14. **The parser and the engine disagree on the extractor version.** The document stays stale and is retried, never recorded as failed or built from an unknown shape. Test: Task 17, `an extractor version mismatch is retried and records nothing`.
15. **The manifest route makes ordinary answers worse.** Then Task 11 does not ship. Gate: Task 11 Step 5.
16. **Link writes can't be used to create nodes.** A link graph only adds edges between nodes that extract already wrote. Test: Task 13, `replaceDocumentLinkRows never creates a node`.
17. **Cross-repo resolution must not leak (release blocker).** For a caller who reads A but not B, every code tool and `graph_neighbors` answers exactly as before B existed: A's reference points at the `package:` node with the same evidence, and nothing names B or hints that it exists. This also holds after B renames or deletes the definition and after B re-publishes another version. Tests: Task 24, `alice's answers are identical with and without repo B`, `alice's answers stay identical after B renames, deletes and re-publishes`; Task 15, `a cross-repo edge is visible only to a caller who reads both repos`.
18. **One publisher never changes another's edges.** Tests: Task 8b, `each publisher of one package name is judged alone`; Task 24, `bob's answers are identical with and without repo C`.
19. **A change in B re-links A, and the sweep settles.** Tests: Task 18, `a change to B's exports re-links A through the sweep, and a second sweep enqueues nothing`, `re-linking A never rewrites A's own export table`; Task 14, `a source that declares none of the changed packages is not behind`.
20. **A rebuild must not lose links** (raised in Plan 8's review, fixed here). Tests: Task 13, `a full replace that clears link writes resets the source's link fingerprint and keeps the export table`; Task 18, `a re-extracted file gets its link evidence back`.

---

## Part A: the engine (`~/dev/graphrag`)

### Task 1: Parser types from the OpenAPI document

**Files:**

- Create: `parser/openapi.json` (a verbatim copy of generic-rag's `services/parser-py/openapi.json` from Plan 5), `src/parser-types.generated.ts` (generated), `src/code/structure.ts`
- Modify: `package.json` (devDependency `openapi-typescript` `^7.13.0`, the same range as generic-rag's root; script `"gen:parser-types": "openapi-typescript parser/openapi.json -o src/parser-types.generated.ts"`), `src/index.ts`, `CLAUDE.md` (a "Parser contract" line naming the copy's origin and sha256, and `pnpm gen:parser-types`)
- Test: `src/code/structure.test.ts`

**Interfaces:**

- Produces:

```ts
// src/code/structure.ts
import type { components } from "../parser-types.generated.js";
type S = components["schemas"];
export type CodeLanguage = S["CodeStructure"]["language"];
export type CodeStructure = S["CodeStructure"];
export type CodeDefinition = S["CodeDefinition"];
export type CodeReference = S["CodeReference"];
export type CodeImport = S["CodeImport"];
export type CodeLiteral = S["CodeLiteral"];
export const CODE_LANGUAGES = [
  "typescript",
  "tsx",
  "javascript",
  "python",
  "java",
  "csharp",
  "go",
] as const;
export const CODE_STRUCTURE_SCHEMA_VERSION = 1;
```

`CODE_LANGUAGES` carries a compile-time check that it covers `CodeLanguage` exactly, as Plan 5 does in `@rag/core`.

- [ ] **Step 0: Record the baseline.** Run `pnpm test && pnpm typecheck` on `feat/engine-code` before any change. Note any test that already fails in the task's commit message, and do not count it against this task.
- [ ] **Step 1: Write the failing tests.** Tests:
  - `CODE_LANGUAGES matches the generated language union` (a type-level test plus a runtime length check of 7)
  - `the generated types accept a v1 CodeStructure fixture`: a typed literal with one of each list entry, its literal carrying `callee`, `argIndex` and `key` (the wire names; Python's `arg_index` is serialized as `argIndex`), compiles and round-trips through `JSON.parse(JSON.stringify(x))`.
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- structure`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement.** Copy the file, add the script and devDependency, run `pnpm install && pnpm gen:parser-types`, write `structure.ts`, export it from `src/index.ts`, and record `sha256sum parser/openapi.json` in `CLAUDE.md`.
- [ ] **Step 4: Run them to verify they pass.** Run `pnpm test -- structure && pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add parser/openapi.json src/parser-types.generated.ts src/code/structure.ts src/code/structure.test.ts src/index.ts package.json pnpm-lock.yaml CLAUDE.md
git commit -m "feat: parser types generated from the OpenAPI document"
```

### Task 2: Model 0.5.0 — repo files, packages, link facts, link graphs and store additions

**Files:**

- Create: `src/packages.ts`, `src/link.ts`
- Modify: `src/builder.ts`, `src/keys.ts`, `src/store.ts`, `src/version.ts`, `package.json`, `src/index.ts`
- Test: `src/packages.test.ts`, `src/link.test.ts`, `src/builder.test.ts`, `src/keys.test.ts`

**Interfaces:**

- Consumes: Task 1; Plan 2's `BuilderInput`, `GraphBuilder`, `BuilderRun`, `runBuilders`, `GraphStore` (with `homeNodes` and `homeCitations`).
- Produces:

```ts
// src/packages.ts
export const PACKAGE_ECOSYSTEMS = ["npm", "pypi", "go", "maven", "nuget"] as const;
export type PackageEcosystem = (typeof PACKAGE_ECOSYSTEMS)[number];
export function isPackageEcosystem(v: string): v is PackageEcosystem;
/** The rules in "Settled here". RangeError on an empty result. */
export function normalizePackageName(ecosystem: PackageEcosystem, name: string): string;
/** packageKey(ecosystem, normalizePackageName(ecosystem, name)) */
export function packageNodeKey(ecosystem: PackageEcosystem, name: string): string;

// src/keys.ts (additions)
export function parseRepoKey(key: string): { repo: string } | null;
/** Splits on the first ":" after "file:", so a path may contain ":". */
export function parseFileKey(key: string): { repo: string; path: string } | null;
/** Splits on the first ":" after "symbol:" and the first "#" after that. */
export function parseSymbolKey(key: string): { repo: string; path: string; qualifiedName: string } | null;
export function parsePackageKey(key: string): { ecosystem: string; name: string } | null;

// src/builder.ts (additions)
export interface RepoFileInput {
  /** GitDocumentFacts.repo: lower-cased slug. */
  repo: string;
  /** Repo-relative POSIX path. */
  path: string;
  commitSha: string;
  language: CodeLanguage | null;
}
export interface BuilderInput {
  /* Plan 2's fields */
  /** Set for every document of a git source with valid facts. */
  repoFile?: RepoFileInput;
  /** Set when repoFile.language is set and the parser returned a structure. */
  code?: CodeStructure;
}
export interface GraphBuilder {
  /* Plan 2's fields */
  /** Facts a later link pass needs. Called only when appliesTo is true. */
  linkFacts?(input: BuilderInput): LinkFacts | null;
}
export interface BuilderRun {
  graph: DocumentGraph;
  builders: string[];
  /** At most one per kind; two builders emitting one kind is a RangeError. */
  linkFacts: LinkFacts[];
}

// src/link.ts
export const LINK_FACT_KINDS = ["code", "manifest", "ecfr"] as const;
export type LinkFactKind = (typeof LINK_FACT_KINDS)[number];
/** Compact tuples keep the stored facts small. */
export type DefTuple = [kind: CodeDefinition["kind"], name: string, qualifiedName: string, lineStart: number, lineEnd: number];
export type ImportTuple = [module: string, name: string | null, alias: string | null, line: number];
export type RefTuple = [kind: "c" | "t", name: string, qualifier: string | null, line: number, enclosing: string | null];
/** Version 2 (U1) adds the literal's call context; version-1 facts, stored before U1, have only the first three elements. */
export type LiteralTuple = [
  value: string,
  shape: CodeLiteral["shape"],
  line: number,
  callee?: string | null,
  argIndex?: number | null,
  key?: string | null,
];
export interface CodeLinkFacts {
  kind: "code";
  /** The builder writes 2; validateLinkFacts also accepts 1 until every code document has rebuilt. */
  version: 1 | 2;
  repo: string;
  path: string;
  language: CodeLanguage;
  extractorVersion: number;
  truncated: boolean;
  defs: DefTuple[];
  imports: ImportTuple[];
  refs: RefTuple[];
  /** Kept for Plan 8's service-call linker. */
  literals: LiteralTuple[];
}
export interface ManifestDependency {
  /** Normalized. */
  name: string;
  range: string | null;
  /** "runtime" | "dev" | "peer" | "optional" | "test" | "build", as the format names it. */
  scope: string;
  line: number;
}
export interface ManifestLinkFacts {
  kind: "manifest";
  version: 1;
  repo: string;
  path: string;
  ecosystem: PackageEcosystem;
  /** The manifest's directory ("" at the repo root). */
  root: string;
  /** Normalized published name, or null. */
  publishes: string | null;
  /** The manifest's own version, when it declares one. */
  publishedVersion: string | null;
  /** Entry files relative to the repo root (package.json main/types/exports["."]), when declared. */
  entries: string[];
  dependencies: ManifestDependency[];
}
export interface EcfrLinkFacts {
  kind: "ecfr";
  version: 1;
  /** termKey scope, "cfr:<title>:<part>". */
  scope: string;
  /** The section's own key. */
  section: string;
  /** Normalized terms this section defines. */
  defines: string[];
}
export type LinkFacts = CodeLinkFacts | ManifestLinkFacts | EcfrLinkFacts;
export function validateLinkFacts(f: LinkFacts): ValidationResult;
/** A published package's export table. Made by the package-exports linker, never by a builder; stored apart from builder facts. */
export type ExportTuple = [name: string, subpath: string, symbol: string];
export interface ExportsLinkFacts {
  kind: "exports";
  version: 1;
  repo: string;
  ecosystem: PackageEcosystem;
  /** Normalized published name. */
  name: string;
  published: string | null;
  exports: ExportTuple[];
  truncated: boolean;
}
export const MAX_PACKAGE_EXPORTS = 20_000;
export function validateExportsFacts(f: ExportsLinkFacts): ValidationResult;

/** What a linker writes for one document: edges between existing nodes, with edge evidence only. */
export interface LinkGraph {
  edges: EdgeRef[];
  evidence: EvidenceSpec[];
}
export const MAX_LINK_EVIDENCE_PER_DOCUMENT = 35_000;
/** Every edge has evidence; every evidence targets an edge in the graph; no `home`; one builder name and version. */
export function validateLinkGraph(g: LinkGraph): ValidationResult;
/** Sorted, canonical JSON of a link graph; the host hashes it to skip unchanged writes. */
export function canonicalLinkGraph(g: LinkGraph): string;

// src/store.ts (additions)
export interface Citation {
  /* existing fields */
  /** The document's revision when the evidence was written: the commit SHA for git documents. */
  revision?: string;
}
export interface NodesByNameQuery {
  kind: NodeKind;
  /** Builder whose home evidence carries detail.name. */
  builder: string;
  name: string;
  /** Match detail.qualifiedName instead of detail.name (the last segment still drives the index). */
  qualified: boolean;
  /** detail.kind filter, for example ["class", "function"]. */
  detailKinds?: readonly string[];
  limit: number; // 1..100
  sourceIds?: readonly string[];
}
export interface LinkWriteResult {
  status: "written" | "stale" | "gone";
  /** Edges skipped because an endpoint node does not exist. */
  droppedEdges: number;
}
// GraphStore<TVisibility> gains:
replaceDocumentGraph(
  documentId: string,
  graph: DocumentGraph,
  build: { contentHash: string; engineVersion: string; linkFacts?: readonly LinkFacts[] },
): Promise<void>;
/** Visible nodes whose visible home evidence from `builder` has the name, case-insensitively, ordered by key. */
nodesByName(visibility: TVisibility, query: NodesByNameQuery): Promise<VisibleNode[]>;
/** Replaces the evidence `linker` wrote for one document. Never creates a node. "stale" when the
 *  document's stored facts of `factsKind` no longer have `contentHash`; "gone" when the document is. */
replaceLinkEvidence(
  documentId: string,
  links: LinkGraph,
  expect: { linker: string; factsKind: LinkFactKind; contentHash: string; linkHash: string },
  /** undefined: the document's export table is untouched; null: deleted; a value: replaced. */
  exports?: ExportsLinkFacts | null,
): Promise<LinkWriteResult>;
```

- `ENGINE_VERSION = "0.5.0"`, with `package.json` `"version": "0.5.0"`.
- `replaceDocumentGraph` writing new `linkFacts` replaces all the document's facts, and clears what any linker wrote for it (its link evidence goes with the full replace).

- [ ] **Step 1: Write the failing tests.** Tests:
  - `packages.test.ts`: `normalizes each ecosystem` (`"Django"`/`"django_rest.framework"` → `django`/`django-rest-framework`; `"Newtonsoft.Json"` → `newtonsoft.json`; maven and go unchanged; npm lower-cased), `rejects an unknown ecosystem and an empty name`.
  - `keys.test.ts`: `parses repo, file, symbol and package keys, including a path with ":" and a qualified name with "."`, `returns null for another kind's key`.
  - `link.test.ts`:
    - `validateLinkGraph rejects node evidence, home, an edge without evidence and evidence without its edge`; `validateLinkGraph rejects mixed builders and more than MAX_LINK_EVIDENCE_PER_DOCUMENT evidence`; `canonicalLinkGraph is stable under edge and evidence order`; `validateLinkFacts rejects a non-integer line, an unknown ecosystem and an empty scope`; `validateLinkFacts accepts version-1 code facts with 3-element literals, requires 6 elements at version 2, and rejects a negative arg index, a callee over 256 characters and a key over 128`; `validateExportsFacts rejects a key of another kind, a bad subpath and more than MAX_PACKAGE_EXPORTS rows`
  - `builder.test.ts`:
    - `runBuilders collects link facts from the builders that ran`; `two builders emitting one fact kind is a RangeError`; `a builder without linkFacts contributes none`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- packages keys link builder`. Expected: FAIL.
- [ ] **Step 3: Implement.** `Citation.revision` is optional, so Plan 2 consumers compile; the three new `GraphStore` members make `@rag/graph` fail to compile until Task 16, which is expected.
- [ ] **Step 4: Run them to verify they pass.** Run `pnpm test && pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add src/packages.ts src/packages.test.ts src/link.ts src/link.test.ts src/builder.ts src/builder.test.ts src/keys.ts src/keys.test.ts src/store.ts src/version.ts package.json src/index.ts
git commit -m "feat: link facts, link graphs, package names and code store reads (engine 0.5.0)"
```

### Task 3: The code builder

**Files:**

- Create: `src/code/builder.ts`
- Modify: `src/index.ts`
- Test: `src/code/builder.test.ts`

**Interfaces:**

- Consumes: Tasks 1 and 2.
- Produces:

```ts
export const CODE_BUILDER_NAME = "code";
export const CODE_BUILDER_VERSION = 1;
/** The /code-structure extractorVersion this engine understands. Bumping it bumps CODE_BUILDER_VERSION. */
export const CODE_EXTRACTOR_VERSION = 2;
export class ExtractorVersionMismatchError extends Error {
  constructor(readonly expected: number, readonly actual: number);
}
export function createCodeBuilder(): GraphBuilder;
```

How it builds (`appliesTo`: `repoFile` and `code` are both set, and `code.language === repoFile.language`):

- **Version check first.** `code.extractorVersion !== CODE_EXTRACTOR_VERSION` throws `ExtractorVersionMismatchError` (the host retries; it is not an invalid graph).
- **Nodes.** `repo` (`repoKey(repo)`), `file` (`fileKey(repo, path)`), and one `symbol` per distinct `qualifiedName` (`symbolKey(repo, path, qualifiedName)`).
- **Edges.**
  - repo `contains` file;
  - file `defines` every symbol;
  - a symbol `contains` each symbol whose `qualifiedName` is its own plus one `.`-segment (the parent is found by trimming the last segment; a missing parent means the file is the container).
- **Evidence** (`builder: "code"`, `builderVersion: CODE_BUILDER_VERSION`):
  - repo node: `home: false`, no lines, `detail: {}`;
  - file node: `home: true`, lines `1…lineCount`, `detail: { language, lineCount, truncated, hasErrors }`;
  - symbol node: `home: true`, the definition's lines, `detail: { name, qualifiedName, kind }`, plus `overloads` (the count) when several definitions share a `qualifiedName`; the first definition's range is kept;
  - each `contains` and `defines` edge: the child definition's lines.
- **Link facts.** A version-2 `CodeLinkFacts` holding the structure's lists as tuples (`call` → `"c"`, `type` → `"t"`; each literal as `[value, shape, line, callee, argIndex, key]`), `truncated` and `extractorVersion`.
- References and imports produce no edges here; the code linker writes them (Task 8).

- [ ] **Step 1: Write the failing tests.** Fixtures are hand-written `CodeStructure` literals for a TypeScript file and a Go file. Tests:
  - `builds repo, file and symbol nodes with line ranges`; `nests methods under their class with contains`; `merges overloads into one symbol and counts them`; `puts name, qualifiedName and kind on the symbol's home evidence, never on the node`; `emits code link facts as tuples`; `carries a literal's callee, argIndex and key into link facts` (literals `{ value: "orders", shape: "name", line: 12, callee: "client.createSender", argIndex: 0, key: null }` and `{ value: "billing", shape: "name", line: 14, callee: null, argIndex: null, key: "queueName" }` become version-2 tuples with those values, pass `validateLinkFacts`, and survive `JSON.parse(JSON.stringify(facts))` unchanged); `does not apply without repoFile or code, or when the languages differ`; `an extractor version mismatch throws ExtractorVersionMismatchError`
  - `the graph validates and stays under MAX_EVIDENCE_PER_DOCUMENT at Plan 5's caps` (5,000 definitions)
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- code/builder`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** and export from `src/index.ts`.
- [ ] **Step 4: Run them to verify they pass.** Run `pnpm test -- code/builder`. Expected: PASS, 9 tests.
- [ ] **Step 5: Commit**

```bash
git add src/code/builder.ts src/code/builder.test.ts src/index.ts
git commit -m "feat: code builder for files, symbols and code link facts"
```

### Task 4: Manifest parsers

**Files:**

- Create: `src/manifest/types.ts`, `src/manifest/npm.ts`, `src/manifest/go.ts`, `src/manifest/python.ts`, `src/manifest/maven.ts`, `src/manifest/nuget.ts`, `src/manifest/scan.ts` (shared line helpers: a minimal tag scanner for XML and a section scanner for TOML, both line-aware)
- Test: one `*.test.ts` per parser, with fixtures under `src/manifest/fixtures/`

**Interfaces:**

- Consumes: Task 2 (`PackageEcosystem`, `normalizePackageName`, `ManifestDependency`).
- Produces:

```ts
// src/manifest/types.ts
export interface ParsedManifest {
  ecosystem: PackageEcosystem;
  /** Normalized, or null when the manifest publishes nothing. */
  publishes: { name: string; version: string | null; line: number } | null;
  entries: string[]; // relative to the manifest's directory
  dependencies: ManifestDependency[];
  /** Lines the parser could not read; counted, never logged. */
  skipped: number;
}
export type ManifestFormat =
  "package.json" | "go.mod" | "requirements" | "pyproject" | "pom" | "msbuild";
/** By base name: package.json, go.mod, requirements*.txt, pyproject.toml, pom.xml,
 *  *.csproj | *.fsproj | *.vbproj | Directory.Packages.props | Directory.Build.props. Else null. */
export function manifestFormat(path: string): ManifestFormat | null;
export function parseManifest(
  format: ManifestFormat,
  text: string,
  path: string,
): ParsedManifest | null;
```

The engine has no runtime dependencies, so every parser works on lines:

| Format         | Publishes                                                                                                                | Dependencies (scope)                                                                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `package.json` | `name` unless `"private": true`; `version`                                                                               | `dependencies` (runtime), `devDependencies` (dev), `peerDependencies` (peer), `optionalDependencies` (optional)                                                                        |
| `go.mod`       | `module`                                                                                                                 | `require` lines and blocks (runtime; `// indirect` → `indirect`)                                                                                                                       |
| `requirements` | never                                                                                                                    | each PEP 508 line (runtime); `-r`, `-e`, `--` options, URLs and comments are skipped                                                                                                   |
| `pyproject`    | `[project] name`, else `[tool.poetry] name`                                                                              | `[project] dependencies` (runtime), `[project.optional-dependencies]` (optional), `[tool.poetry.dependencies]` (runtime, `python` skipped), `[tool.poetry.group.*.dependencies]` (dev) |
| `pom`          | `groupId:artifactId` of the project (the parent's `groupId` when the project omits it)                                   | each `<dependency>`'s `groupId:artifactId`, `<version>` as range, `<scope>` (default runtime); `${…}` versions kept as written                                                         |
| `msbuild`      | `<PackageId>`, else the project file's base name unless `<IsPackable>false` or `<IsTestProject>true`; never for `.props` | `<PackageReference Include Version>` (runtime), `<PackageVersion Include Version>` in `Directory.Packages.props` (runtime)                                                             |

`package.json` is read with `JSON.parse` for meaning; each name's line is then found by scanning from its section key's line for the first `"<name>"\s*:`. A manifest that fails to parse returns `null`.

- [ ] **Step 1: Write the failing tests.** For each format: `reads publishes, dependencies, ranges, scopes and lines from <format>`, with a fixture that starts with a blank line or comment block. Plus:
  - `a private package.json publishes nothing`; `go.mod require blocks and // indirect`; `requirements skips options, URLs and comments and counts them`; `pyproject reads PEP 621 and Poetry`; `pom uses the parent groupId when the project omits it`; `a test project publishes nothing`
  - `manifestFormat matches base names only` (`src/package.json` yes; `package.json.bak`, `lock/package-lock.json` no)
  - `malformed JSON, XML or TOML returns null`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- manifest`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to verify they pass.** Run `pnpm test -- manifest`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add src/manifest/
git commit -m "feat: line-aware manifest parsers for npm, Go, Python, Maven and NuGet"
```

### Task 5: The manifest builder

**Files:**

- Create: `src/manifest/builder.ts`
- Modify: `src/index.ts`
- Test: `src/manifest/builder.test.ts`

**Interfaces:**

- Consumes: Tasks 2 and 4.
- Produces:

```ts
export const MANIFEST_BUILDER_NAME = "manifest";
export const MANIFEST_BUILDER_VERSION = 1;
export function createManifestBuilder(): GraphBuilder;
```

How it builds (`appliesTo`: `repoFile` is set and `manifestFormat(repoFile.path)` is not null; it reads `input.markdown`, the stored redacted text):

- **Nodes.** `repo`, `file` (the manifest), and one `package` node (`packageNodeKey`) per published or depended-on name.
- **Edges.** repo `contains` file; repo `publishes` package; repo `depends_on` package.
- **Evidence** (`builder: "manifest"`):
  - file node: `home: true`, `detail: { ecosystem }`; repo node: `home: false`;
  - each package node: `home: false`, at the line that names it;
  - `publishes`: the name's line, `confidence: "exact"`, `detail: { version }` when known;
  - `depends_on`: the dependency's line, `confidence: "exact"`, `detail: { range, scope }` (range omitted when null).
- **Link facts.** `ManifestLinkFacts`, with `root` the manifest's directory and `entries` made relative to the repo root.
- A manifest that fails to parse builds the repo and file nodes only, with `detail.parsed: false` on the file evidence.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `a package.json publishes and depends with version ranges`
  - `dependency evidence points at the dependency's own line`: the fixture has two leading blank lines and a comment.
  - `a requirements file depends without publishing`
  - `two repos depending on one package share its node`: the two graphs' package keys are equal.
  - `an unparseable manifest builds only the repo and the file`; `emits manifest link facts with root and entries`; `does not apply to package-lock.json or to a non-git document`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- manifest/builder`. Expected: FAIL.
- [ ] **Step 3: Implement** and export from `src/index.ts`.
- [ ] **Step 4: Run them to verify they pass.** Run `pnpm test -- manifest/builder`. Expected: PASS, 7 tests.
- [ ] **Step 5: Commit**

```bash
git add src/manifest/builder.ts src/manifest/builder.test.ts src/index.ts
git commit -m "feat: manifest builder for repo publishes and depends_on package"
```

### Task 6: The linker registry

**Files:**

- Create: `src/linker.ts`
- Modify: `src/index.ts`
- Test: `src/linker.test.ts`

**Interfaces:**

- Consumes: Task 2.
- Produces:

```ts
export interface LinkSourceDocument<F extends LinkFacts = LinkFacts> {
  documentId: string;
  facts: F;
  /** Present only for a linker with needsMarkdown. The stored, redacted text. */
  markdown?: string;
}
export interface LinkStats {
  resolved: number;
  ambiguous: number;
  unresolved: number;
  /** References with no binding and no usable candidate; not stored. */
  dropped: number;
}
export interface LinkDocumentResult {
  links: LinkGraph;
  stats: LinkStats;
  /** publishesExports linkers only: the document's export table, or null when it publishes none. */
  exports?: ExportsLinkFacts | null;
}
export interface ExternalPackageExports {
  documentId: string;
  sourceId: string;
  facts: ExportsLinkFacts;
}
export interface LinkIndexContext {
  /** Other sources' export tables for the packages this source declares. Set only for readsPackageExports. */
  packageExports: readonly ExternalPackageExports[];
}
/** A cross-document pass over one source. Pure: the host loads facts and writes results. */
export interface SourceLinker<TIndex = unknown> {
  /** `^[a-z][a-z0-9-]*$`; also the evidence builder name of what it writes. Never a builder's name. */
  readonly name: string;
  /** Integer ≥ 1. Raising it re-links every document. */
  readonly version: number;
  /** Fact kinds the index reads, across the whole source. */
  readonly indexKinds: readonly LinkFactKind[];
  /** Fields of the facts the index reads; the host may blank the other arrays to save memory. ["*"] means every field. */
  readonly indexFields: Readonly<
    Partial<Record<LinkFactKind, readonly string[]>>
  >;
  /** Documents with facts of this kind get link evidence from this linker. */
  readonly writesFor: LinkFactKind;
  readonly needsMarkdown: boolean;
  /** Returns an export table per document (package-exports only). */
  readonly publishesExports?: boolean;
  /** Gets other sources' export tables in buildIndex's context (code-xrepo only). */
  readonly readsPackageExports?: boolean;
  buildIndex(
    docs: readonly LinkSourceDocument[],
    context?: LinkIndexContext,
  ): TIndex;
  linkDocument(index: TIndex, doc: LinkSourceDocument): LinkDocumentResult;
}
export function assertLinkerRegistry(
  linkers: readonly SourceLinker[],
  builders: readonly GraphBuilder[],
): void;
/** `${ENGINE_VERSION}+link:${name}@${version}` for each linker, sorted by name, joined by "+". */
export function graphLinkVersion(linkers: readonly SourceLinker[]): string;
```

`assertLinkerRegistry` rejects duplicate names, bad names, non-integer versions, and a linker named like a builder. That rule keeps a link write (which deletes by builder name) from ever deleting a builder's evidence. It also rejects more than one `publishesExports` linker, a publisher whose `writesFor` isn't `"manifest"`, and a `readsPackageExports` linker whose `writesFor` isn't `"code"`. Plan 8's `externalKinds` is a separate field; these two don't use it.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `graphLinkVersion is stable under registry order`; `assertLinkerRegistry rejects duplicates, bad names, bad versions and a builder's name`; `assertLinkerRegistry rejects two export publishers, and a publisher or reader with the wrong writesFor`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- linker`. Expected: FAIL.
- [ ] **Step 3: Implement** and export from `src/index.ts`.
- [ ] **Step 4: Run them to verify they pass.** Run `pnpm test -- linker`. Expected: PASS, 3 tests.
- [ ] **Step 5: Commit**

```bash
git add src/linker.ts src/linker.test.ts src/index.ts
git commit -m "feat: source linker contract and registry"
```

### Task 7: The code linker's index and import resolution

**Files:**

- Create: `src/code/repo-index.ts`, `src/code/imports.ts`
- Test: `src/code/repo-index.test.ts`, `src/code/imports.test.ts`

**Interfaces:**

- Consumes: Tasks 2 and 6.
- Produces:

```ts
// src/code/repo-index.ts
export interface IndexedDefinition {
  path: string;
  qualifiedName: string;
  name: string;
  kind: CodeDefinition["kind"];
  topLevel: boolean;
}
export interface RepoIndex {
  repo: string;
  /** path → language, for every code file in the source. */
  files: ReadonlyMap<string, CodeLanguage>;
  /** path → its definitions. */
  definitionsByPath: ReadonlyMap<string, readonly IndexedDefinition[]>;
  /** lower-cased short name → definitions across the repo (for name-only matches). */
  definitionsByName: ReadonlyMap<string, readonly IndexedDefinition[]>;
  /** Manifests in the source, by root directory. */
  manifests: readonly ManifestLinkFacts[];
  /** Normalized package name → ecosystem, for every dependency any manifest declares. */
  declaredPackages: ReadonlyMap<string, PackageEcosystem>;
  /** In-repo workspace packages: normalized name → manifest. */
  workspacePackages: ReadonlyMap<string, ManifestLinkFacts>;
  /** Go module path of each go.mod root. */
  goModules: readonly { root: string; module: string }[];
}
export function createRepoIndex(docs: readonly LinkSourceDocument[]): RepoIndex;

// src/code/imports.ts
export type ImportTarget =
  | { kind: "files"; paths: readonly string[] } // in-repo module: one file, or a Go/Java package directory's files
  | { kind: "workspace"; root: string; entries: readonly string[] } // an in-repo package by its manifest name
  | { kind: "package"; ecosystem: PackageEcosystem; name: string } // a declared external package
  | { kind: "none" };
export function resolveImport(
  index: RepoIndex,
  fromPath: string,
  language: CodeLanguage,
  module: string,
  name: string | null,
): ImportTarget;
```

Import rules, per language (my calls):

| Language    | In-repo                                                                                                                                                                                                                                                                    | Package                                                                                                   |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| TS, TSX, JS | `./` and `../` joined to the file's directory, trying the path as written, then `.ts .tsx .d.ts .js .jsx .mjs .cjs`, then `/index.*` in the same order; a `.js` specifier also tries `.ts` and `.tsx`. A bare specifier equal to a workspace package's name → `workspace`. | The npm package name of a bare specifier (`@scope/name` or the first segment) when a manifest declares it |
| Python      | Relative (`.`, `..`) from the file's package directory; absolute `a.b` → `a/b.py` or `a/b/__init__.py` under the repo root, `src/`, or any manifest root                                                                                                                   | The top-level module, PEP 503-normalized, when declared                                                   |
| Go          | An import path under a go.mod `module` → that directory's `.go` files (a Go package)                                                                                                                                                                                       | The longest declared module path that prefixes the import                                                 |
| Java        | `a.b.C` → files ending in `/a/b/C.java`; `a.b.*` → `.java` files in directories ending in `/a/b`                                                                                                                                                                           | none (Maven coordinates don't map to Java packages)                                                       |
| C#          | none (`using` doesn't name files)                                                                                                                                                                                                                                          | none                                                                                                      |

- [ ] **Step 1: Write the failing tests.** Tests:
  - `index.test`: `indexes definitions by path and by name, marks top-level ones, and collects declared and workspace packages`
  - `imports.test`, one case per row: `resolves a relative TypeScript import with extension and index fallbacks`, `maps a .js specifier to its .ts file`, `resolves a workspace package by name`, `maps a scoped npm specifier to its declared package`, `resolves Python relative and absolute imports under src/`, `resolves a Go import to its package directory`, `resolves Java single and wildcard imports`, `C# usings resolve to none`, `an undeclared bare specifier resolves to none`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- repo-index imports`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to verify they pass.** Run `pnpm test -- repo-index imports`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add src/code/repo-index.ts src/code/repo-index.test.ts src/code/imports.ts src/code/imports.test.ts
git commit -m "feat: per-repo code index and import resolution"
```

### Task 8: Reference resolution and the code linker

**Files:**

- Create: `src/code/resolve.ts`, `src/code/linker.ts`
- Modify: `src/index.ts`
- Test: `src/code/resolve.test.ts`, `src/code/linker.test.ts`

**Interfaces:**

- Consumes: Tasks 2, 6 and 7.
- Produces:

```ts
// src/code/resolve.ts
export const MAX_AMBIGUOUS_CANDIDATES = 5;
export type Resolution =
  | { confidence: "resolved"; target: IndexedDefinition }
  | { confidence: "ambiguous"; targets: readonly IndexedDefinition[] }
  | {
      confidence: "unresolved";
      ecosystem: PackageEcosystem;
      packageName: string;
      /** The import's module text; the cross-repo linker takes the subpath from it. */
      module: string;
      /** The name to look up in the package's export table; null for a default or bare wildcard import. */
      imported: string | null;
    }
  | { confidence: null; reason: "no-candidate" | "too-many" };
export function resolveReference(
  index: RepoIndex,
  file: CodeLinkFacts,
  ref: RefTuple,
): Resolution;

// src/code/linker.ts
export const CODE_LINKER_NAME = "code-link";
export const CODE_LINKER_VERSION = 1;
export function createCodeLinker(): SourceLinker<RepoIndex>;
```

Resolution order for one reference (first match wins):

1. **No qualifier, lexical scope.** Walk outward from `enclosing` (`A.b.c`, then `A.b`, then `A`, then top level): a definition in the same file named `<scope>.<name>` → `resolved`.
2. **No qualifier, import binding.** An import in the same file whose `alias ?? name` equals the name:
   - its target is `files` → a top-level definition named after the imported `name` in those files → `resolved` (a `"default"` import resolves to the target's top-level definition named after the local alias, else to its only top-level class or function);
   - `workspace` → the package-scoped rule: top-level definitions with that name under the package's root; exactly 1 → `resolved`, 2–5 → `ambiguous`;
   - `package` → `unresolved` to that package.
3. **No qualifier, same package.** Go: another `.go` file in the same directory defines it at top level. Java: another file in the same directory. Either → `resolved`.
4. **Qualifier `this`, `self` or `super`.** A member `<class>.<name>` of the innermost enclosing class in the same file → `resolved`; otherwise fall through to 7.
5. **Qualifier names a whole-module import** (`import * as ns`, Python `import a.b as ns`, a Go package's last path segment or alias). Resolve the module as in 2, then look up `name` in it.
6. **Qualifier names a class** resolvable by steps 1–3 → `<Class>.<name>` in that class's file → `resolved`.
7. **Name-only.** In-repo definitions with that short name (methods for a qualified call, any kind otherwise): 1–5 → `ambiguous` (each is a target), 0 → `no-candidate`, more than 5 → `too-many`. Never `resolved`.

The linker (`indexKinds: ["code", "manifest"]`, `indexFields: { code: ["repo","path","language","defs","imports"], manifest: ["*"] }`, `writesFor: "code"`, `needsMarkdown: false`) writes for each code file:

- **Imports.** file `imports` file for a `files` target (one edge per file; `resolved`), file `imports` package for a `package` target (`unresolved`, `detail: { module }`). Evidence at the import's line.
- **References.** `calls` for `"c"`, `references` for `"t"`. The source node is `symbolKey(repo, path, enclosing)` when `enclosing` is set, otherwise the file. Destinations: the target symbol, each ambiguous candidate (`detail: { candidates }`), or the package node (`detail: { name }`). Evidence at the reference's line, `builder: "code-link"`.
- **Self-loops** (a recursive call resolving to its own enclosing symbol) are kept; Plan 1's walk handles cycles.
- **Edges are de-duplicated** by kind, source and destination; each reference keeps its own evidence row, up to `MAX_LINK_EVIDENCE_PER_DOCUMENT`, then `stats.dropped` counts the rest.

- [ ] **Step 1: Write the failing tests.** Fixtures are hand-written `LinkSourceDocument`s for a small TypeScript repo (two packages in a workspace), a Python repo, a Go module, a Java repo and a C# repo. Tests:
  - `resolves a call through lexical scope`; `resolves this.method to the enclosing class's member`; `resolves an imported function through a relative import`; `resolves a namespace import's member`; `resolves a workspace package import by the package-scoped rule`; `resolves a Go call to another file of the same package`; `resolves a Java static call through its class import`; `name-only matches are ambiguous up to five candidates and dropped above`; `a call into a declared external package is unresolved to the package node, with its module and imported name`; `an undeclared, unbound call is dropped and counted`; `a top-level reference has the file as its source`; `writes imports edges for files and packages`
  - `the link graph validates and every endpoint is a node the code or manifest builder writes`: build each fixture file with `createCodeBuilder` and `createManifestBuilder`, then check every edge endpoint key is in those graphs.
  - `renaming a definition changes the callers' link graphs`: rename `load` to `fetchAll` in one file's facts; the other file's link graph changes from `resolved` to `dropped`.
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- code/resolve code/linker`. Expected: FAIL.
- [ ] **Step 3: Implement** and export `createCodeLinker`, `CODE_LINKER_NAME`, `CODE_LINKER_VERSION` and `MAX_AMBIGUOUS_CANDIDATES` from `src/index.ts`.
- [ ] **Step 4: Run them to verify they pass.** Run `pnpm test -- code/resolve code/linker`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add src/code/resolve.ts src/code/resolve.test.ts src/code/linker.ts src/code/linker.test.ts src/index.ts
git commit -m "feat: per-repo reference resolution with confidence, and the code linker"
```

### Task 8b: Package export tables and the cross-repo linker

Numbered 8b so that the task numbers Plans 8 and 12 cite stay valid.

**Files:**

- Create: `src/versions.ts`, `src/code/exports.ts`, `src/code/exports-linker.ts`, `src/code/xrepo-linker.ts`
- Modify: `src/index.ts`
- Test: `src/versions.test.ts`, `src/code/exports.test.ts`, `src/code/xrepo-linker.test.ts`

**Interfaces:**

- Consumes: Tasks 2, 6, 7 and 8.
- Produces:

```ts
// src/versions.ts
/** true or false when the syntax is supported and both sides are present; otherwise null ("Settled here"). */
export function satisfiesRange(
  ecosystem: PackageEcosystem,
  range: string | null,
  version: string | null,
): boolean | null;

// src/code/exports.ts
/** One publishing manifest's table, from its own repo's index; null when it publishes nothing or the ecosystem has no table. */
export function computePackageExports(
  index: RepoIndex,
  manifest: ManifestLinkFacts,
): ExportsLinkFacts | null;

// src/code/exports-linker.ts
export const PACKAGE_EXPORTS_LINKER_NAME = "package-exports";
export const PACKAGE_EXPORTS_LINKER_VERSION = 1;
/** indexKinds ["code", "manifest"], code-link's indexFields, writesFor "manifest", publishesExports; its links are always empty. */
export function createPackageExportsLinker(): SourceLinker<RepoIndex>;

// src/code/xrepo-linker.ts
export const CROSS_REPO_LINKER_NAME = "code-xrepo";
export const CROSS_REPO_LINKER_VERSION = 1;
export interface CrossRepoIndex {
  repo: RepoIndex;
  /** By `${ecosystem}:${name}`, each publisher's table. */
  tables: ReadonlyMap<string, readonly ExternalPackageExports[]>;
}
/** indexKinds ["code", "manifest"], code-link's indexFields, writesFor "code", readsPackageExports. */
export function createCrossRepoLinker(): SourceLinker<CrossRepoIndex>;
```

The rules are in "Settled here" (cross-repo symbol resolution). For each reference that `resolveReference` returns as `unresolved` with a non-null `imported`, the linker writes one edge per matching symbol of each publisher: `calls` for `"c"`, `references` for `"t"`, from the same source node `code-link` uses, with evidence at the reference's line. Imports get no cross-repo edge. `LinkStats` counts edges as `resolved` or `ambiguous`, and package references with no match as `unresolved`.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `versions.test.ts`:
    - `evaluates npm ranges`: `^1.2.0` against `1.9.0` is true and against `2.0.0` false; also `~1.2.0`, `1.x`, `>=1 <2`, `1.0.0 - 1.5.0`, `^1 || ^2` and a prerelease.
    - `evaluates PEP 440 specifiers`; `returns null for go, maven and nuget, for tags, file: and workspace: ranges, and for a missing side`
  - `exports.test.ts`:
    - `npm maps dist entries back to src and falls back to src/index`; `exports names re-exported through in-repo imports, three files deep, skipping cycles`; `python __init__ and submodules give subpaths`; `go exports only upper-case names, per package directory`; `maven and nuget have no table`; `caps the table and sets truncated`
  - `xrepo-linker.test.ts`. Fixtures are two TypeScript repos, two Python repos and two Go modules, as hand-written `LinkSourceDocument`s:
    - `resolves an imported function to the one publisher's definition`; `resolves a namespace import's member through the table`; `links a Go call at the import's subpath, as ambiguous (a go.mod has no version)`; `a version outside the range writes nothing, and an unknown version is ambiguous`; `a name with several symbols in one table is ambiguous up to five and dropped above`
    - `each publisher of one package name is judged alone`: adding a second publisher's table leaves the first publisher's edges and evidence deep-equal.
    - `default imports and name-only matches never cross repos`; `code-link's link graph is identical with and without other sources' tables`; `every endpoint is a node the code builder writes in one of the two repos`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- versions code/exports xrepo-linker`. Expected: FAIL.
- [ ] **Step 3: Implement** and export every name above from `src/index.ts`.
- [ ] **Step 4: Run them to verify they pass.** Run `pnpm test -- versions code/exports xrepo-linker code/linker`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add src/versions.ts src/versions.test.ts src/code/exports.ts src/code/exports.test.ts src/code/exports-linker.ts src/code/xrepo-linker.ts src/code/xrepo-linker.test.ts src/index.ts
git commit -m "feat: package export tables, version ranges and the cross-repo linker"
```

### Task 9: eCFR link facts and the `uses_term` linker

**Files:**

- Create: `src/ecfr/term-linker.ts`
- Modify: `src/ecfr/builder.ts` (`linkFacts`; `ECFR_BUILDER_VERSION = 2`), `src/index.ts`
- Test: `src/ecfr/term-linker.test.ts`, `src/ecfr/builder.test.ts`

**Interfaces:**

- Consumes: Tasks 2 and 6; Plan 2's `createEcfrBuilder`, `readEcfrIdentity`, `termKey`, `parseTermKey`.
- Produces:

```ts
export const ECFR_BUILDER_VERSION = 2; // was 1: every eCFR section rebuilds once, to write its facts
export const ECFR_TERM_LINKER_NAME = "ecfr-terms";
export const ECFR_TERM_LINKER_VERSION = 1;
export const MAX_TERM_USES_PER_SECTION = 200;
export function createEcfrTermLinker(): SourceLinker<EcfrTermIndex>;
```

- **Facts.** The eCFR builder's `linkFacts` returns `{ kind: "ecfr", version: 1, scope: "cfr:<title>:<part>", section: cfrKey(...), defines: [...] }` for every section, including those that define nothing.
- **Index.** Defined terms per scope, longest first, with the section that defines each.
- **Linking** (`writesFor: "ecfr"`, `needsMarkdown: true`). For each section, find each defined term of its own scope in its markdown: case-insensitive, on word boundaries, after the same normalization `termKey` uses. Write one `uses_term` edge per distinct term (section → `termKey(scope, term)`), with evidence at the first matching line (`builder: "ecfr-terms"`). Skip the term's own definition lines in the section that defines it. A longer term that matches suppresses a shorter term inside the same span ("service connected" over "service"). At most `MAX_TERM_USES_PER_SECTION` terms per section.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `the eCFR builder emits facts for every section, with its defined terms`; `links a section to each defined term it uses, at the first line`; `does not link a term in another part's scope`; `skips the term's own definition lines`; `a longer term wins over a shorter one in the same span`; `caps uses per section`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- ecfr`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to verify they pass.** Run `pnpm test -- ecfr`. Expected: PASS, with Plan 2's eCFR tests updated for version 2.
- [ ] **Step 5: Commit**

```bash
git add src/ecfr/term-linker.ts src/ecfr/term-linker.test.ts src/ecfr/builder.ts src/ecfr/builder.test.ts src/index.ts
git commit -m "feat: eCFR link facts and the uses_term linker (eCFR builder v2)"
```

### Task 10: Pack engine 0.5.0

**Files:**

- Modify: `CLAUDE.md`, whose `pack:vendor` line names the tarball version, and whose "Parser contract" line Task 1 added

- [ ] **Step 1: Verify.** Run `pnpm test && pnpm typecheck`. Expected: PASS (pre-existing failures as recorded in Task 1).
- [ ] **Step 2: Pack.** Run `pnpm pack:vendor`. Expected: `dist-pack/graphrag-engine-0.5.0.tgz`. Record `sha256sum dist-pack/graphrag-engine-0.5.0.tgz` for Task 16.
- [ ] **Step 3: Check the exports.** Run `tar -xzOf dist-pack/graphrag-engine-0.5.0.tgz package/dist/index.d.ts | grep -E "createCodeBuilder|createManifestBuilder|createCodeLinker|createPackageExportsLinker|createCrossRepoLinker|satisfiesRange|createEcfrTermLinker|graphLinkVersion|validateLinkGraph|normalizePackageName|parseSymbolKey"`. Expected: every name is present.
- [ ] **Step 4: Commit**

```bash
git add CLAUDE.md
git commit -m "chore: pack engine 0.5.0"
```

### Interfaces Part B builds on (engine 0.5.0)

- Builders: `createCodeBuilder`, `CODE_BUILDER_NAME`, `CODE_BUILDER_VERSION`, `CODE_EXTRACTOR_VERSION`, `ExtractorVersionMismatchError`; `createManifestBuilder`, `MANIFEST_BUILDER_NAME`, `manifestFormat`; Plan 2's `createEcfrBuilder` at version 2.
- Builder input: `BuilderInput.repoFile?: RepoFileInput`, `BuilderInput.code?: CodeStructure`; `BuilderRun.linkFacts`.
- Link facts and graphs: `LinkFacts` (`CodeLinkFacts`, `ManifestLinkFacts`, `EcfrLinkFacts`), `LINK_FACT_KINDS`, `validateLinkFacts`, `ExportsLinkFacts`, `validateExportsFacts`, `LinkGraph`, `validateLinkGraph`, `canonicalLinkGraph`, `MAX_LINK_EVIDENCE_PER_DOCUMENT`.
- Linkers: `SourceLinker` (with `publishesExports`, `readsPackageExports`), `LinkSourceDocument`, `LinkStats`, `LinkIndexContext`, `ExternalPackageExports`, `assertLinkerRegistry`, `graphLinkVersion`, `createCodeLinker`, `createPackageExportsLinker`, `createCrossRepoLinker`, `createEcfrTermLinker`; `satisfiesRange`.
- Store: `GraphStore.replaceDocumentGraph(..., build.linkFacts?)`, `nodesByName`, `replaceLinkEvidence(..., exports?)`, `LinkWriteResult`, `NodesByNameQuery`, `Citation.revision?`.
- Keys and packages: `parseRepoKey`, `parseFileKey`, `parseSymbolKey`, `parsePackageKey`, `PACKAGE_ECOSYSTEMS`, `normalizePackageName`, `packageNodeKey`.
- Parser types: `CodeStructure`, `CodeLanguage`, `CODE_LANGUAGES`, `CODE_STRUCTURE_SCHEMA_VERSION`.

---

## Part B: generic-rag graph build (`~/dev/generic-rag-graph-code`)

### Task 11: The parser returns manifests byte for byte (gated by `pnpm eval`)

**Files:**

- Create: `services/parser-py/app/code/parse_text.py`
- Modify: `services/parser-py/app/main.py` (call it right after Plan 5's `parse_code_file`, through `run_in_threadpool`), `services/parser-py/openapi.json` (re-export with `python -m scripts.export_openapi`, in case the metadata docs change; the schema does not), `services/parser-py/README.md`, `services/parser-py/AGENTS.md`, `docs/architecture/ARCHITECTURE.md` ("Parser sidecar": one bullet)
- Test: `services/parser-py/tests/test_parse_text.py`

**Where the parser lives.** Check before starting:

- If G3 (Plan 11 Task 16) has not run and `services/parser-py` still exists in generic-rag, edit it in place, as written.
- If G3 has run and the parser lives only in `rag-parser`:
  - Make the same change in the `rag-parser` repo (the same paths without the `services/parser-py/` prefix) as a 1.x minor release.
  - The steps' tests run in `rag-parser`.
  - Keep the contract test on both sides: `rag-parser`'s own, and generic-rag's from Plan 11 Task 12.
  - In this plan, re-pin `parser-release.json` in generic-rag to the new release.
  - Run generic-rag's contract test against the new release.

**Interfaces:**

- Consumes: Plan 5 Task 6 (`parse_code_file`, `max_code_bytes()`, the `_post` test helper and `record_markitdown`).
- Produces:
  - `TEXT_CONFIG_NAMES: frozenset[str]` = `package.json`, `pom.xml`, `go.mod`, `pyproject.toml`, `Directory.Packages.props`, `Directory.Build.props`
  - `TEXT_CONFIG_PATTERNS: tuple[str, ...]` = `requirements*.txt`, `*.csproj`, `*.fsproj`, `*.vbproj` (matched with `fnmatch` on the lower-cased base name; the names above are matched case-insensitively too)
  - `is_text_config(fname: str) -> bool`
  - `parse_text_config_file(raw: bytes, fname: str, mime: str) -> ParsedDocument | None`. It returns `None` (falling through to today's routing) when `is_text_config` is false, the bytes aren't strict UTF-8, the text contains `\x00`, or it exceeds `max_code_bytes()`. Otherwise `markdown` is the decoded text byte for byte with only a leading U+FEFF removed; `title` is `Path(fname).name`; `tables` is `[]`; `metadata` is `{"parser": "text", "mime_type": mime, "source_filename": fname}`; `code_layout` is `None`.
  - Plan 8 extends `TEXT_CONFIG_NAMES` and `TEXT_CONFIG_PATTERNS` for deploy manifests.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `test_a_manifest_with_leading_blank_lines_comes_back_byte_for_byte`: `"\n\n<?xml version=\"1.0\"?>\n<project>\r\n</project>\n"` as `pom.xml`; `markdown` equals the input and `record_markitdown` saw no call.
  - `test_requirements_variants_and_csproj_match`: `requirements-dev.txt`, `App.CSPROJ`, `src/package.json` match; `package-lock.json`, `requirements.in`, `notes.txt` don't.
  - `test_a_bom_is_removed_without_moving_lines`; `test_non_utf8_or_nul_falls_through_to_markitdown`; `test_an_oversized_manifest_falls_through_to_markitdown`
  - `test_code_files_still_take_the_code_route`: a `.py` file still has `metadata.parser == "code"`.
- [ ] **Step 2: Run them to verify they fail.** From `services/parser-py`, run `python -m pytest tests/test_parse_text.py -v`. Expected: FAIL.
- [ ] **Step 3: Implement**, then run `python -m scripts.export_openapi` and `python -m pytest tests/ -v`. Expected: PASS, including Plan 5's snapshot test.
- [ ] **Step 4: Rebuild and re-chunk.** Manifests already stored in generic-rag keep MarkItDown's text until their next sync re-parses them. Plan 6's git sources sync from scratch; no backfill is needed for them. Say so in `services/parser-py/AGENTS.md`.
- [ ] **Step 5: The eval gate.** Run `pnpm eval` on this branch and on `origin/main`, against the same seeded corpus. Record both result lines in the commit body. If any metric drops, stop: this task does not ship, and Tasks 4–5's manifest builder falls back to whatever line numbers MarkItDown's text gives (tell the owner).
- [ ] **Step 6: Commit**

```bash
git add services/parser-py/app/code/parse_text.py services/parser-py/app/main.py services/parser-py/openapi.json services/parser-py/tests/test_parse_text.py services/parser-py/README.md services/parser-py/AGENTS.md docs/architecture/ARCHITECTURE.md
git commit -m "feat(parser): return manifest files byte for byte" -m "pnpm eval before: <result line>" -m "pnpm eval after: <result line>"
```

### Task 12: Migration, schema and the graph index guard

**Files:**

- Create: `packages/db/drizzle/00NN_graph_code.sql`, `packages/db/src/schema-graph-link.ts`
- Modify: `packages/db/drizzle/meta/_journal.json`, `packages/db/src/index.ts` (`export * from "./schema-graph-link.js"`), `packages/db/src/required-indexes.ts`
- Test: `packages/db/src/migration-guard.test.ts` (a new `00NN graph code` describe in the style of the `0035` block), `packages/db/src/required-indexes.test.ts`, `packages/db/src/graph-link-schema.live.test.ts`

**Interfaces:**

- Consumes: Plan 2 Task 7 (`REQUIRED_GRAPH_INDEXES`, `IndexExistenceRunner.listGraphIndexNames`).
- Produces:
  - Drizzle `graphLinkFacts`, `graphLinkWrites`, `graphLinkState`, `graphPackageExports`, with row types `GraphLinkFactsRow`, `GraphLinkWritesRow`, `GraphLinkStateRow`, `GraphPackageExportsRow`
  - `REQUIRED_GRAPH_INDEXES` gains `graph_evidence_home_name_idx`, `graph_link_facts_source_kind_idx` and `graph_package_exports_name_idx`
  - `listGraphIndexNames()` also reads `pg_indexes` for `graph_link_facts` and `graph_package_exports`

```sql
-- 00NN_graph_code.sql — GraphRAG code path (D-<nn>). Hand-written, forward-only.
-- graph_link_facts: what a builder recorded for the link pass, written with the document's graph.
-- graph_link_writes: the hash of what each linker last wrote for a document, to skip unchanged writes.
-- graph_link_state: per source, the fingerprint and the declared-exports digest of the last link run.
-- graph_package_exports: each publishing manifest's export table, written by the package-exports linker.
CREATE TABLE graph_link_facts (
  document_id   uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  kind          text NOT NULL CONSTRAINT graph_link_facts_kind_check CHECK (kind IN ('code', 'manifest', 'ecfr')),
  source_id     uuid NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  content_hash  text NOT NULL,
  facts_version integer NOT NULL CHECK (facts_version >= 1),
  facts         jsonb NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_id, kind));
--> statement-breakpoint
CREATE INDEX graph_link_facts_source_kind_idx ON graph_link_facts (source_id, kind, document_id);
--> statement-breakpoint
CREATE TABLE graph_link_writes (
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  linker      text NOT NULL CHECK (length(linker) > 0),
  link_hash   text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_id, linker));
--> statement-breakpoint
CREATE TABLE graph_link_state (
  source_id       uuid PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
  fingerprint     text NOT NULL,
  link_version    text NOT NULL,
  exports_digest  text,
  linked_at       timestamptz NOT NULL DEFAULT now(),
  stats           jsonb NOT NULL DEFAULT '{}'::jsonb);
--> statement-breakpoint
CREATE TABLE graph_package_exports (
  document_id  uuid PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  source_id    uuid NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  ecosystem    text NOT NULL,
  name         text NOT NULL,
  exports_hash text NOT NULL,
  facts        jsonb NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now());
--> statement-breakpoint
CREATE INDEX graph_package_exports_name_idx ON graph_package_exports (ecosystem, name, document_id);
--> statement-breakpoint
CREATE INDEX graph_evidence_home_name_idx ON graph_evidence (builder, lower(detail->>'name'))
  WHERE home AND detail ? 'name';
```

Journal entry: `{ "idx": <NN-1>, "version": "7", "when": 1816000000000, "tag": "00NN_graph_code", "breakpoints": true }`. Add the four tables and three indexes to `PROTECTED_OBJECTS` in `migration-guard.test.ts`. `graph_evidence` may already be large (eCFR); the index build blocks writes to it for its duration. Say so in the D-record (Task 24) and deploy outside a sync window.

- [ ] **Step 1: Write the failing tests.** Tests:
  - the migration-guard case: journaled directly after the previous tail with a greater `when`
  - `assertRequiredIndexes names a missing graph_evidence_home_name_idx`, with a fake runner
  - live, `graph_link_facts rejects an unknown kind and cascades with its document`
  - live, `graph_link_writes, graph_link_state and graph_package_exports cascade with their document and source`
  - live, `the home name index is used for a lower(name) lookup` (`EXPLAIN` shows `graph_evidence_home_name_idx`)
- [ ] **Step 2: Run them to verify they fail.** Run `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan07 pnpm --filter @rag/db test -- migration-guard required-indexes graph-link-schema`. Expected: FAIL.
- [ ] **Step 3: Implement.** Update every fake `IndexExistenceRunner` the tests use (`required-indexes.test.ts`, `packages/runtime/src/boot-core.test.ts`).
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command, then `pnpm --filter @rag/runtime test -- boot-core`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add packages/db/drizzle/00NN_graph_code.sql packages/db/drizzle/meta/_journal.json packages/db/src/schema-graph-link.ts packages/db/src/index.ts packages/db/src/required-indexes.ts packages/db/src/required-indexes.test.ts packages/db/src/migration-guard.test.ts packages/db/src/graph-link-schema.live.test.ts packages/runtime/src/boot-core.test.ts
git commit -m "feat(db): graph link facts, link writes, link state and the home name index"
```

### Task 13: Link facts with the document write, and link evidence writes

**Files:**

- Create: `packages/db/src/graph-link-write.ts`
- Modify: `packages/db/src/graph-write.ts` (export `lockDocumentGraph` and `withGraphWriteRetry`, extracted from `writeOnce` and `replaceDocumentGraphRows` with no behaviour change; `replaceDocumentGraphRows`'s `build` gains `linkFacts?`), `packages/db/src/index.ts`
- Test: `packages/db/src/graph-write.live.test.ts`, `packages/db/src/graph-link-write.live.test.ts`

**Interfaces:**

- Consumes: Task 12; `graph-write.ts` on `origin/main` (`DocumentGraphRows`, `GraphEdgeInput`, `GraphEvidenceInput`, `MAX_GRAPH_WRITE_ATTEMPTS`, `pgCode`).
- Produces:

```ts
// graph-write.ts
export type GraphTx = Parameters<Parameters<Db["transaction"]>[0]>[0];
/** pg_advisory_xact_lock(hashtextextended(documentId::text, 0)), as today. */
export async function lockDocumentGraph(
  tx: GraphTx,
  documentId: string,
): Promise<void>;
/** Runs `fn` in a transaction, retrying on 23503 or a vanished row up to MAX_GRAPH_WRITE_ATTEMPTS. */
export async function withGraphWriteRetry<T>(
  db: Db,
  fn: (tx: GraphTx, attempt: number) => Promise<T>,
): Promise<T>;
export interface GraphLinkFactsInput {
  kind: "code" | "manifest" | "ecfr";
  factsVersion: number;
  facts: Record<string, unknown>;
}
// replaceDocumentGraphRows(db, documentId, rows, build: { contentHash; engineVersion; linkFacts?: GraphLinkFactsInput[] }, opts)
// In the same transaction: DELETE the document's graph_link_facts and graph_link_writes, then
// INSERT the new facts (source_id from documents, content_hash = build.contentHash). When it deleted
// any graph_link_writes row, it sets the source's graph_link_state.fingerprint to 'reset', which never
// equals a sha256, so the next link run rewrites the cleared links. It never touches graph_package_exports.

// graph-link-write.ts
export interface DocumentLinkRows {
  edges: GraphEdgeInput[];
  evidence: GraphEvidenceInput[]; // edge targets only
}
export interface ReplaceDocumentLinkRowsResult {
  status: "written" | "stale" | "gone";
  droppedEdges: number;
}
export interface PackageExportsWrite {
  ecosystem: string;
  name: string;
  facts: Record<string, unknown>;
  exportsHash: string; // sha256 of the canonical facts
}
export async function replaceDocumentLinkRows(
  db: Db,
  documentId: string,
  rows: DocumentLinkRows,
  expect: {
    linker: string;
    factsKind: "code" | "manifest" | "ecfr";
    contentHash: string;
    linkHash: string;
  },
  exports?: PackageExportsWrite | null, // undefined: untouched; null: deleted; a value: upserted
): Promise<ReplaceDocumentLinkRowsResult>;
```

`replaceDocumentLinkRows`, inside `withGraphWriteRetry`, locks the document, then checks `graph_link_facts.content_hash` for `(documentId, factsKind)`: no row is `"gone"` if the document is missing and `"stale"` otherwise, another hash is `"stale"`, and either way nothing is written. Otherwise it deletes the document's evidence from `linker`, looks up endpoint nodes by `(kind, key)` without inserting, drops each edge with a missing endpoint (counting `droppedEdges`), inserts the rest as `graph-write.ts` does (a vanished edge id retries), applies `exports` to `graph_package_exports` (`source_id` from the document), and upserts `graph_link_writes`. A 23503 after the last attempt with the document gone returns `"gone"`; anything else is rethrown.

- [ ] **Step 1: Write the failing tests.** In `graph-write.live.test.ts`:
  - `writes link facts with the graph and replaces them on the next write`; `a full document replace clears the document's link writes`; `a full replace that clears link writes resets the source's link fingerprint and keeps the export table`

  In `graph-link-write.live.test.ts`:
  - `writes link edges between existing nodes and records the link hash`
  - `replaces only the linker's own evidence`: the document's `code` builder evidence survives.
  - `replaceDocumentLinkRows never creates a node`: an edge to a missing node is dropped and counted.
  - `a link whose endpoint is gone is dropped, and the rest are written`
  - `replaceDocumentLinkRows skips a document whose facts changed`: `"stale"`, nothing written, the export table untouched.
  - `writes, keeps and deletes a package export table with the link write`; `a deleted document is gone`
  - `concurrent link and extract writes of one document serialize`: run both with `Promise.all`; afterwards either the link evidence exists with the extract's facts hash, or none does.
  - `a link write racing orphan cleanup still commits`, using Plan 1's cleanup race harness.

- [ ] **Step 2: Run them to verify they fail.** Run `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan07 pnpm --filter @rag/db test -- graph-write graph-link-write`. Expected: FAIL.
- [ ] **Step 3: Implement.** The refactor of `graph-write.ts` keeps every existing test passing unchanged.
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command plus `graph-leak graph-orphans`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add packages/db/src/graph-write.ts packages/db/src/graph-write.live.test.ts packages/db/src/graph-link-write.ts packages/db/src/graph-link-write.live.test.ts packages/db/src/index.ts
git commit -m "feat(db): link facts in the document write, and link evidence writes"
```

### Task 14: Link-job reads

**Files:**

- Create: `packages/db/src/graph-link-read.ts`
- Modify: `packages/db/src/index.ts`
- Test: `packages/db/src/graph-link-read.live.test.ts`

**Interfaces:**

- Consumes: Task 12.
- Produces:

```ts
export interface LinkFactsDigestRow {
  documentId: string;
  kind: "code" | "manifest" | "ecfr";
  contentHash: string;
  factsVersion: number;
}
/** Every facts row of the source's active, unquarantined documents, ordered by document id and kind. */
export async function listLinkFactsDigest(
  db: Db,
  sourceId: string,
): Promise<LinkFactsDigestRow[]>;
export interface LinkFactsPageRow extends LinkFactsDigestRow {
  facts: Record<string, unknown>;
  /** Only when `withMarkdown`. */
  markdown?: string;
  /** graph_link_writes.link_hash for `linker`, when asked. */
  linkHash?: string | null;
}
/** One page, ordered by document id. `blank` lists top-level array fields to return as [] (the index projection). */
export async function listLinkFactsPage(
  db: Db,
  q: {
    sourceId: string;
    kinds: readonly ("code" | "manifest" | "ecfr")[];
    afterDocumentId: string | null;
    limit: number; // 1..1000
    blank?: readonly string[];
    withMarkdown?: boolean;
    linker?: string;
  },
): Promise<LinkFactsPageRow[]>;
export async function getGraphLinkState(
  db: Db,
  sourceId: string,
): Promise<GraphLinkStateRow | null>;
/** facts->>'repo' of any code or manifest facts row of the source, or null. Callers check readability first. */
export async function getSourceRepoSlug(
  db: Db,
  sourceId: string,
): Promise<string | null>;
export async function recordGraphLinkState(
  db: Db,
  s: {
    sourceId: string;
    fingerprint: string;
    linkVersion: string;
    stats: Record<string, number>;
  },
): Promise<void>; // a no-op when the source is gone
// GraphLinkStateRow gains exportsDigest: string | null; recordGraphLinkState's argument gains exportsDigest: string.

/** Export tables of other built sources' active, unquarantined manifests, for the (ecosystem, name)
 *  pairs any manifest facts row of `sourceId` declares as a dependency. Ordered by document id. */
export async function listDeclaredPackageExports(
  db: Db,
  sourceId: string,
): Promise<
  { documentId: string; sourceId: string; facts: Record<string, unknown> }[]
>;
/** Hex sha256 over `document_id:exports_hash` of exactly those rows, in that order ("" hashed when none). */
export async function getDeclaredExportsDigest(
  db: Db,
  sourceId: string,
): Promise<string>;
/** Built sources with code facts whose declared-exports digest differs from graph_link_state.exports_digest
 *  (no state row counts as different). One statement, sharing the digest's SQL fragment. */
export async function listSourcesBehindDeclaredExports(
  db: Db,
): Promise<string[]>;
```

These are system reads for the worker. Only active, unquarantined documents of the source count, the same rule `listStaleGraphDocuments` uses; there is no caller scope.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `the digest lists facts of active documents only, in a stable order`: an inactive and a quarantined document are absent.
  - `pages facts in document order and blanks the asked fields`; `returns markdown and the linker's last hash when asked`; `records and reads link state; a deleted source is a no-op`; `getSourceRepoSlug returns the slug of a git source and null for an eCFR source`; `lists only the declared packages' tables, from other built sources`; `the declared digest changes when a declared table changes and not when another does`; `a source that declares none of the changed packages is not behind`; `a source behind its declared digest is listed until it records the current one`
- [ ] **Step 2: Run them to verify they fail.** Run `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan07 pnpm --filter @rag/db test -- graph-link-read`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add packages/db/src/graph-link-read.ts packages/db/src/graph-link-read.live.test.ts packages/db/src/index.ts
git commit -m "feat(db): link-job reads for facts, digests and link state"
```

### Task 15: Code reads — nodes by name and the citation revision

**Files:**

- Create: `packages/db/src/graph-name.ts`
- Modify: `packages/db/src/graph-read.ts` (`citationsFor` selects the revision; `GraphCitationRow.revision`), `packages/db/src/index.ts`, `packages/db/src/graph-volume.live.test.ts`
- Test: `packages/db/src/graph-name.live.test.ts`, `packages/db/src/graph-leak.live.test.ts`

**Interfaces:**

- Consumes: Task 12; `graph-visibility.ts`; Plan 2's `readSnapshot`, `citationsFor`, `GraphNodeRow`.
- Produces:
  - `GraphCitationRow.revision: string | null`: `documents.metadata->'extra'->'git'->>'commitSha'` when it matches `^[0-9a-f]{40}$`, otherwise null. It is read from the citation's own document, which `visibleEvidenceFrom` has already admitted.
  - `visibleNodesByName(db: Db, vis: GraphVisibility, q: { kind: string; builder: string; name: string; qualified: boolean; detailKinds?: readonly string[]; limit: number }): Promise<GraphNodeRow[]>`:
    - evidence `ge.home AND ge.detail ? 'name' AND ge.builder = $builder AND lower(ge.detail->>'name') = lower($lastSegment)` through `visibleEvidenceFrom` (the `home` and `?` terms are written out so the planner can use the partial index); with `qualified`, also `lower(ge.detail->>'qualifiedName') = lower($name)`; with `detailKinds`, `ge.detail->>'kind' = ANY(...)`;
    - nodes of `kind`, ordered by key, at most `limit` (1–100, `RangeError` otherwise), each with its capped citations;
    - the same read-only repeatable-read snapshot as `graph-read.ts`; `isGraphDenyAll` returns empty without a query.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `finds symbols by short name and by qualified name, case-insensitively`; `filters by definition kind and caps at the limit`; `citations carry the git commit SHA and null for other documents`
  - In `graph-leak.live.test.ts`, each with a "sees" caller and a "sees nothing" caller:
    - `a symbol in a hidden repo is not found by name`
    - `a publishes edge is hidden when the publisher's manifest is hidden`: A depends on and B publishes `package:npm:x`; a caller scoped to A sees the package node and A's `depends_on` edge, and no `publishes` edge or B repo node.
    - `an ambiguous candidate in a hidden repo is never a neighbour`
    - `a cross-repo edge is visible only to a caller who reads both repos`: callers of A only, B only and both.
    - `name lookups respect the caller's source pick`
  - In `graph-volume.live.test.ts`: `visibleNodesByName uses graph_evidence_home_name_idx` (EXPLAIN, no Seq Scan on `graph_evidence`).
- [ ] **Step 2: Run them to verify they fail.** Run `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan07 pnpm --filter @rag/db test -- graph-name graph-leak graph-volume`. Expected: FAIL.
- [ ] **Step 3: Implement.** No permission SQL outside `graph-visibility.ts` helpers.
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command. Expected: PASS, and the existing Plan 1 and Plan 2 leak cases still pass.
- [ ] **Step 5: Commit**

```bash
git add packages/db/src/graph-read.ts packages/db/src/graph-name.ts packages/db/src/graph-name.live.test.ts packages/db/src/graph-leak.live.test.ts packages/db/src/graph-volume.live.test.ts packages/db/src/index.ts
git commit -m "feat(db): visible nodes by name and the commit SHA on citations"
```

### Task 16: Vendor engine 0.5.0, the adapter, the builder input and the registries

**Files:**

- Create: `packages/graph/src/linkers.ts`, `packages/graph/src/link-facts.ts`
- Modify:
  - `packages/graph/package.json` (the tarball path; `@rag/core` if it is not already a dependency)
  - `packages/graph/vendor/` (delete the previous tarball; add `graphrag-engine-0.5.0.tgz` from Task 10)
  - `packages/graph/src/store.ts`, `packages/graph/src/builders.ts`, `packages/graph/src/builder-input.ts`, `packages/graph/src/index.ts`, `packages/graph/AGENTS.md`
  - `pnpm-lock.yaml` (through `pnpm install` only)
- Test: `packages/graph/src/store.test.ts`, `packages/graph/src/store.live.test.ts`, `packages/graph/src/builders.test.ts`, `packages/graph/src/linkers.test.ts`, `packages/graph/src/builder-input.test.ts`

**Interfaces:**

- Consumes: Tasks 10, 13, 14 and 15; Plan 6's `readGitDocumentFacts` (`@rag/core`).
- Produces:
  - `createGraphStore` implements `nodesByName` (over `visibleNodesByName`), `replaceLinkEvidence` (over `replaceDocumentLinkRows`, with `exports` mapped by `toPackageExportsWrite`), `replaceDocumentGraph` with `linkFacts` (mapped to `GraphLinkFactsInput`, each checked with `validateLinkFacts` first; an invalid one throws `InvalidDocumentGraphError`), and `Citation.revision` (mapped from `GraphCitationRow.revision`, omitted when null). `replaceLinkEvidence` validates with `validateLinkGraph` before touching the database.
  - `GRAPH_BUILDERS` appends `createCodeBuilder()` and `createManifestBuilder()`; `GRAPH_BUILD_VERSION` follows.
  - `GRAPH_LINKERS: readonly SourceLinker[] = [createCodeLinker(), createPackageExportsLinker(), createCrossRepoLinker(), createEcfrTermLinker()]`, checked once with `assertLinkerRegistry(GRAPH_LINKERS, GRAPH_BUILDERS)`. **This is the linker registration point:** Plan 8 appends its linker here.
  - `GRAPH_LINK_VERSION: string = graphLinkVersion(GRAPH_LINKERS)`
  - `toBuilderInput(doc: GraphBuildDocument, extras?: { code?: CodeStructure }): BuilderInput`. It sets `repoFile` from `readGitDocumentFacts(doc.metadata)` (`repo`, `path`, `commitSha`, `language`) and passes `extras.code` through.
  - A compile-time guard in `builder-input.ts`: `const _codeStructureAssignable = (x: CoreCodeStructure): EngineCodeStructure => x;`
  - In `link-facts.ts`: `toLinkFactsInput(facts: LinkFacts): GraphLinkFactsInput` (`factsVersion` is `facts.version`), `linkHash(links: LinkGraph, linker: SourceLinker, exports?: ExportsLinkFacts | null): string`, the sha256 (`node:crypto`) of `${linker.name}@${linker.version}\n${canonicalLinkGraph(links)}` plus, when `exports` is given, its canonical JSON; and `toPackageExportsWrite(facts: ExportsLinkFacts): PackageExportsWrite`.
  - Re-exported engine names, so that services, worker and runtime need no direct engine dependency: `SourceLinker`, `LinkSourceDocument`, `LinkFacts`, `LinkGraph`, `LinkStats`, `ExtractorVersionMismatchError`, `CODE_EXTRACTOR_VERSION`, `parseRepoKey`, `parseFileKey`, `parseSymbolKey`, `parsePackageKey`, `packageNodeKey`, `normalizePackageName`, `isPackageEcosystem`, `PACKAGE_ECOSYSTEMS`, `symbolKey`, `fileKey`, `repoKey`, `isKeyOfKind`, `isNodeKind`, `isEdgeKind`.
  - `AGENTS.md`: the "Vendored version" line becomes `graphrag-engine-0.5.0.tgz sha256 <hash from Task 10>`.

- [ ] **Step 1: Swap the tarball.** Change the dependency to `"@graphrag/engine": "file:./vendor/graphrag-engine-0.5.0.tgz"`, then run `pnpm install`. Expected: `@rag/graph` fails to typecheck (missing `nodesByName` and `replaceLinkEvidence`).
- [ ] **Step 2: Write the failing tests.** Tests:
  - `maps link facts on writes and revision on citations` (unit)
  - `replaceLinkEvidence rejects an invalid link graph before the database` (unit)
  - `nodesByName reads through the caller's scope and source pick` (live, with a caller that sees nothing)
  - `GRAPH_BUILD_VERSION names the engine and the code, manifest and eCFR builders` (and Plan 9's `pages` when present)
  - `a git document gets a file node or a document node, never both`: run `GRAPH_BUILDERS` over `README.md`, `docs/guide.mdx`, `src/index.ts` (with a structure) and `package.json` from one git source; each graph has exactly one of a `file:` or `document:` node for its own path, and no two builders apply to one document. Without Plan 9, the two markdown paths get neither.
  - `GRAPH_LINK_VERSION names code-link, package-exports, code-xrepo and ecfr-terms, and no linker shares a builder's name`
  - `toBuilderInput sets repoFile from git facts and leaves it unset without them`
  - `linkHash changes with the linker version and the export table, and not with edge order`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to verify they pass.** Run `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan07 pnpm --filter @rag/graph test && pnpm --filter @rag/graph typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add packages/graph/package.json packages/graph/vendor/graphrag-engine-0.5.0.tgz packages/graph/src/store.ts packages/graph/src/store.test.ts packages/graph/src/store.live.test.ts packages/graph/src/builders.ts packages/graph/src/builders.test.ts packages/graph/src/linkers.ts packages/graph/src/linkers.test.ts packages/graph/src/link-facts.ts packages/graph/src/builder-input.ts packages/graph/src/builder-input.test.ts packages/graph/src/index.ts packages/graph/AGENTS.md pnpm-lock.yaml
git rm packages/graph/vendor/graphrag-engine-0.4.0.tgz  # the previous tarball, whatever its version
git commit -m "feat(graph): engine 0.5.0, code and manifest builders, linkers and link writes"
```

### Task 17: Extract asks the parser for code structure

**Files:**

- Create: `apps/worker/src/handlers/graph-code-structure.ts`
- Modify: `apps/worker/src/handlers/graph-extract.ts`, `apps/worker/AGENTS.md`
- Test: `apps/worker/src/handlers/graph-code-structure.test.ts`, `apps/worker/src/handlers/graph-extract.test.ts`

**Interfaces:**

- Consumes: Task 16; Plan 5's `CodeStructureExtractor` (`WorkerDeps.parser: HttpParserClient` implements it); Plan 6's `readGitDocumentFacts`, `GIT_MAX_FILE_BYTES_CEILING`.
- Produces:

```ts
/** Null when the document is not a git code file or is over the parser's byte cap (logged as graph.extract.code_too_large).
 *  A ParserError is rethrown so pg-boss retries. */
export async function fetchCodeStructure(
  parser: CodeStructureExtractor,
  doc: GraphBuildDocument,
  log: Logger,
): Promise<CodeStructure | null>;
```

The extract handler (Plan 2's order is unchanged up to step 7) now:

- calls `fetchCodeStructure` before `runBuilders`, and passes the result to `toBuilderInput(doc, { code })`;
- writes `run.linkFacts` through `graphStore.replaceDocumentGraph(..., { contentHash, engineVersion: GRAPH_BUILD_VERSION, linkFacts })`;
- treats `ExtractorVersionMismatchError` like a transient error: it logs `{ documentId, expected, actual, marker: "graph.extract.extractor_mismatch" }` at warn, records nothing, and rethrows, so the document stays stale until the parser and engine agree.

The byte cap is `Buffer.byteLength(markdown, "utf8") > GIT_MAX_FILE_BYTES_CEILING`, which equals Plan 5's `PARSER_MAX_CODE_BYTES` default, so the parser's 413 is never reached.

- [ ] **Step 1: Write the failing tests.** Use a fake parser. Tests:
  - `fetchCodeStructure asks for the git language and returns the structure`; `a non-git or non-code document makes no parser call`; `an oversized file is skipped without a parser call`; `a parser failure is rethrown for retry`
  - `builds a TypeScript file into symbols and writes its code link facts` (extract, with a fake `GraphStore` capturing `linkFacts`)
  - `builds a package.json into publishes and depends_on`; `an extractor version mismatch is retried and records nothing`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm --filter @rag/worker test -- graph-code-structure graph-extract`. Expected: FAIL.
- [ ] **Step 3: Implement.** Add a "Code structure" bullet to `apps/worker/AGENTS.md`.
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command. Expected: PASS, and Plan 2's extract tests still pass.
- [ ] **Step 5: Commit**

```bash
git add apps/worker/src/handlers/graph-code-structure.ts apps/worker/src/handlers/graph-code-structure.test.ts apps/worker/src/handlers/graph-extract.ts apps/worker/src/handlers/graph-extract.test.ts apps/worker/AGENTS.md
git commit -m "feat(worker): extract builds code files from the parser's code structure"
```

### Task 18: The `rag.graph_link` and `rag.graph_orphans` jobs

**Files:**

- Create: `apps/worker/src/handlers/graph-link.ts`, `apps/worker/src/handlers/graph-link-run.ts` (the paging and write loop, so each file stays under 400 lines), `apps/worker/src/handlers/graph-orphans.ts`
- Modify: `packages/ingestion/src/queue.ts`, `packages/ingestion/src/index.ts`, `apps/worker/src/handlers/graph-reconcile.ts` (enqueue the link at the end of every run), `apps/worker/src/main.ts`, `apps/worker/AGENTS.md`
- Test: `apps/worker/src/handlers/graph-link.test.ts`, `apps/worker/src/handlers/graph-link.live.test.ts`, `apps/worker/src/handlers/graph-orphans.test.ts`, `apps/worker/src/handlers/graph-reconcile.test.ts`, `packages/ingestion/src/queue.test.ts`

**Interfaces:**

- Consumes: Tasks 13, 14 and 16; Plan 2's `listStaleGraphDocuments`, `getGraphBuildDocument`, `enqueueGraphReconcile`, `GRAPH_BUILD_VERSION`; Plan 1's `GraphStore.deleteOrphans`.
- Produces:

```ts
// packages/ingestion/src/queue.ts
JOB_NAMES.graphLink = "rag.graph_link";
JOB_NAMES.graphOrphans = "rag.graph_orphans";
export interface GraphLinkPayload {
  sourceId: string;
  reason: string;
  attempt?: number;
}
export const GRAPH_LINK_EXPIRE_SECONDS = 3600;
export const GRAPH_ORPHANS_EXPIRE_SECONDS = 1800;
export const GRAPH_LINK_MAX_DEFERRALS = 30;
export const GRAPH_LINK_DEFER_SECONDS = 60;
export function enqueueGraphLink(
  boss: PgBoss,
  payload: GraphLinkPayload,
  opts?: { startAfterSeconds?: number },
): Promise<string | null>;
export function enqueueGraphOrphans(boss: PgBoss): Promise<string | null>;

// apps/worker/src/handlers/graph-link.ts
export async function handleGraphLink(
  job: JobWithMetadata<GraphLinkPayload | null>,
  deps: WorkerDeps,
): Promise<void>;
// apps/worker/src/handlers/graph-link-run.ts
export interface LinkRunResult {
  fingerprint: string;
  stats: Record<string, number>;
}
/** sha256 of the link version, every digest row and the declared-exports digest. */
export function linkFingerprint(
  linkVersion: string,
  digest: readonly LinkFactsDigestRow[],
  exportsDigest: string,
): string;
export async function runSourceLinkers(
  deps: { db: Db; graphStore: GraphStore<AuthorizationScope>; log: Logger },
  sourceId: string,
  linkers: readonly SourceLinker[],
): Promise<LinkRunResult>;
// apps/worker/src/handlers/graph-orphans.ts
export async function handleGraphOrphans(
  job: JobWithMetadata<null>,
  deps: WorkerDeps,
): Promise<void>;
```

`handleGraphLink`, in order (each early exit writes nothing):

1. Graph off or `deps.graphStore` null → return. A payload without a UUID `sourceId` → warn and return.
2. The source is missing or its build switch is off (`listBuiltGraphSources(db, [sourceId])` is empty) → return.
3. `listStaleGraphDocuments({ sourceId, buildVersion: GRAPH_BUILD_VERSION, afterId: null, limit: 1 })` is non-empty:
   - `attempt < GRAPH_LINK_MAX_DEFERRALS` → `enqueueGraphLink(..., { attempt: attempt + 1 }, { startAfterSeconds: GRAPH_LINK_DEFER_SECONDS })` and return;
   - otherwise log `{ sourceId, marker: "graph.link.stale_proceeded" }` and continue.
4. Read `exportsDigest = getDeclaredExportsDigest(db, sourceId)` once, before any paging. The fingerprint is `linkFingerprint(GRAPH_LINK_VERSION, <every listLinkFactsDigest row>, exportsDigest)`. Equal to `getGraphLinkState(...).fingerprint` → log `graph.link.unchanged` and return.
5. `runSourceLinkers`, for each linker in registry order:
   - **Index.** Page `listLinkFactsPage({ kinds: linker.indexKinds, blank: <array fields outside indexFields>, limit: 1000 })` into memory and call `buildIndex`. A `readsPackageExports` linker also gets `{ packageExports }` from `listDeclaredPackageExports(db, sourceId)`, each row checked with `validateExportsFacts` (an invalid one is skipped and counted as `badExports`).
   - **Write.** Page documents of `writesFor` (limit 200, `withMarkdown: linker.needsMarkdown`, `linker: linker.name`). For each, call `linkDocument`, then compute `linkHash`. Equal to the stored hash → skip. Otherwise call `graphStore.replaceLinkEvidence(documentId, links, { linker: linker.name, factsKind: linker.writesFor, contentHash, linkHash }, exports)`, where `exports` is the result's table for a `publishesExports` linker and `undefined` for the others. The link hash covers the table.
   - **Count.** Sum `written`, `unchanged`, `stale`, `gone`, `droppedEdges` and the `LinkStats` per linker.
   - A linker that throws on one document (a bug, not a race) logs `{ sourceId, documentId, errorName, marker: "graph.link.document_failed" }` and continues with the next document.
6. `recordGraphLinkState` with the fingerprint, `GRAPH_LINK_VERSION`, `exportsDigest` and the counts. If any write came back `"stale"`, record the fingerprint as `stale:<fingerprint>` so the next run never matches it.
7. `enqueueGraphOrphans`. Log `{ sourceId, ...counts, marker: "graph.link" }`.

`handleGraphReconcile` (Plan 2) calls `enqueueGraphLink(boss, { sourceId, reason: "reconcile" })` after its last page, inside a try/catch that warns `graph.link_enqueue_failed`, whether or not it enqueued any extract. That covers deletions: a sync that only deletes files changes the digest.

`handleGraphOrphans` calls `deps.graphStore.deleteOrphans()`, then runs the exports sweep: `enqueueGraphLink(boss, { sourceId, reason: "package-exports" })` for each of `listSourcesBehindDeclaredExports(db)`. A failed enqueue warns `{ sourceId, errorName, marker: "graph.link.sweep_enqueue_failed" }` and continues. It logs `{ edges, nodes, enqueued, marker: "graph.orphans" }`.

- [ ] **Step 1: Write the failing tests.** Unit tests (fake store, db stub, fake boss):
  - `defers while the source has stale documents`; `links anyway after 30 deferrals`; `an unchanged source is skipped by its fingerprint`; `does nothing when the graph or the source's build switch is off`; `skips a document whose link hash is unchanged`
  - `a linker error on one document is logged without keys and the run continues`: assert that the captured pino output contains no `symbol:` and no path.
  - `a stale write poisons the recorded fingerprint`; `enqueues orphan cleanup once per run`; `reconcile enqueues a link after its last page, also when nothing was stale`; `a failed link enqueue does not fail the reconcile`
  - `queue.test.ts`: `link and orphan queues are stately with per-source and corpus singleton keys`
  - `the fingerprint covers the declared packages' export tables`; `a readsPackageExports linker gets the declared tables, and a publisher's table goes to the write`
  - `graph-orphans.test.ts`: `deletes orphans and logs counts`, `the sweep enqueues sources behind their declared exports and logs only a count`, `a failed sweep enqueue does not fail the orphan job`

  Live tests (`graph-link.live.test.ts`; real `@rag/db`, real engine builders and linkers, a fake parser):
  - `resolves a call across two files of one repo`: two TypeScript files extracted through the extract handler, then one link run; a `calls` edge with `resolved` evidence exists.
  - `renaming a definition re-links its callers in other files`: re-extract the callee file with the definition renamed, reconcile, link; the old `resolved` evidence is gone.
  - `a re-extracted file gets its link evidence back`: call `graphStore.replaceDocumentGraph` again for the caller file with the same graph and facts (what a rebuild after a version bump does), reconcile, link. The content and facts are unchanged, so without Task 13's reset the fingerprint would match and the run would skip the source. With it, the run proceeds and the evidence is back although its link hash is unchanged.
  - `writes uses_term for an eCFR part`; `a second run writes nothing`
  - `resolves a call into a package another repo publishes`: B publishes `shared` and exports `load`; after B's run, the orphan job and A's run, A's caller has a `resolved` `code-xrepo` edge to B's `load`, and its `code-link` edge to `package:npm:shared` is unchanged.
  - `a change to B's exports re-links A through the sweep, and a second sweep enqueues nothing`
  - `re-linking A never rewrites A's own export table` (A publishes too; its `updated_at` is unchanged)

- [ ] **Step 2: Run them to verify they fail.** Run `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan07 pnpm --filter @rag/worker test -- graph-link graph-orphans graph-reconcile && pnpm --filter @rag/ingestion test -- queue`. Expected: FAIL.
- [ ] **Step 3: Implement.** Register both handlers in `main.ts` next to the graph extract handler, with batch size 1 and `localConcurrency` 1. Add a "Link and orphan jobs" note to `apps/worker/AGENTS.md`.
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add apps/worker/src/handlers/graph-link.ts apps/worker/src/handlers/graph-link-run.ts apps/worker/src/handlers/graph-link.test.ts apps/worker/src/handlers/graph-link.live.test.ts apps/worker/src/handlers/graph-orphans.ts apps/worker/src/handlers/graph-orphans.test.ts apps/worker/src/handlers/graph-reconcile.ts apps/worker/src/handlers/graph-reconcile.test.ts apps/worker/src/main.ts apps/worker/AGENTS.md packages/ingestion/src/queue.ts packages/ingestion/src/queue.test.ts packages/ingestion/src/index.ts
git commit -m "feat(worker): rag.graph_link with in-repo and cross-repo resolution, and rag.graph_orphans with the exports sweep"
```

### Interfaces Part C builds on

- `GraphStore<AuthorizationScope>` (through `CoreDeps.graphStore` and `ServiceDeps.graphStore`) with `findNode`, `neighborhood`, `homeNodes`, `homeCitations` and `nodesByName`. Citations carry `revision` (the commit SHA) for git documents.
- Symbol nodes have home evidence from the `code` builder with `detail: { name, qualifiedName, kind, overloads? }`; file nodes have home evidence with `detail: { language, lineCount, truncated, hasErrors }`.
- Edges: repo `contains` file, file `defines` symbol, symbol `contains` symbol (builder `code`); repo `publishes` and `depends_on` package with `detail: { version }` or `{ range, scope }` (builder `manifest`); file `imports` file or package, symbol or file `calls` and `references` symbol or package, with `confidence` (builder `code-link`); symbol or file `calls` and `references` a symbol in another repo, `resolved` or `ambiguous`, `detail: { via: "package", name }` (builder `code-xrepo`).
- `@rag/graph` re-exports the key helpers (`parseSymbolKey`, `parseFileKey`, `parseRepoKey`, `parsePackageKey`, `packageNodeKey`, `normalizePackageName`, `PACKAGE_ECOSYSTEMS`).

---

## Part C: code tools (`~/dev/generic-rag-graph-code`)

### Task 19: The code-tools switch and which sources a graph read may reach

**Files:**

- Create: `packages/services/src/graph-sources.ts`
- Modify: `packages/core/src/graph-env.ts` (`codeTools`), `packages/db/src/graph-settings.ts` (`listBuiltGraphSources` gains a `kinds` filter and returns `kind`), `packages/services/src/cfr-references.ts` (calls `graphReadableSources`), `packages/services/src/index.ts`, `env.example`
- Test: `packages/core/src/graph-env.test.ts`, `packages/services/src/graph-sources.test.ts`, `packages/db/src/graph-settings.live.test.ts`, `packages/services/src/cfr-references.test.ts`

**Interfaces:**

- Consumes: Plan 2's `GraphConfigSchema`, `listBuiltGraphSources`, `GraphSourceRow`; Plan 4's `UserScope`.
- Produces:
  - `GRAPH_CODE_TOOLS_ENABLED` (default `false`; only `true` and `false`), parsed to `config.graph.codeTools: boolean`.
  - `GraphSourceRow.kind: string`, and `listBuiltGraphSources(db, sourceIds?, opts?: { kinds?: readonly string[]; excludeKinds?: readonly string[] })`.

```ts
// packages/services/src/graph-sources.ts
export const CODE_SOURCE_KINDS = ["git"] as const;
export type GraphReader =
  | { kind: "user"; userScope: UserScope } // resolveUserScope succeeded
  | { kind: "scope"; scope: AuthorizationScope }; // anyone else: static tokens, stdio, web or Teams assertions
/** Built sources this reader may read through the graph, intersected with `requested`.
 *  `git` sources only for a user reader with config.graph.codeTools on. */
export async function graphReadableSources(
  deps: ServiceDeps,
  reader: GraphReader,
  requested?: readonly string[],
): Promise<GraphSourceRow[]>;
/** The scope a graph read must use: the user's own for a user reader. */
export function readerScope(reader: GraphReader): AuthorizationScope;
```

Plan 2's `getCfrReferences` calls `graphReadableSources` with a `scope` reader, so a `git` source never reaches it. The graph-context path in `ask` and `graph_answer` is left as Plan 2 (and Plan 9's `GRAPH_CONTEXT_LINKS`) made it ("Settled here").

- [ ] **Step 1: Write the failing tests.** Tests:
  - `GRAPH_CODE_TOOLS_ENABLED defaults to off and rejects yes`
  - `listBuiltGraphSources filters by kind` (live)
  - `a scope reader never gets a git source`; `a user reader gets git sources only with code tools on`; `requested ids narrow and never widen`
  - `cfr_references never reads a git source` (a built git source in scope; the fake store records the `sourceIds` it was given)
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm --filter @rag/core test -- graph-env && pnpm --filter @rag/services test -- graph-sources cfr-references && TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan07 pnpm --filter @rag/db test -- graph-settings`. Expected: FAIL.
- [ ] **Step 3: Implement.** Document the variable in `env.example` next to `GRAPH_ENABLED`, saying the owner turns it on only after the live fidelity run passes.
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add packages/core/src/graph-env.ts packages/core/src/graph-env.test.ts packages/db/src/graph-settings.ts packages/db/src/graph-settings.live.test.ts packages/services/src/graph-sources.ts packages/services/src/graph-sources.test.ts packages/services/src/cfr-references.ts packages/services/src/cfr-references.test.ts packages/services/src/index.ts env.example
git commit -m "feat(services): code-tools switch; git sources reach graph reads only for users"
```

### Task 20: Symbol services — `find_symbol`, `symbol_references`, `symbol_callees`, `code_impact`

**Files:**

- Create: `packages/services/src/code-graph-view.ts` (shared views, citation mapping and the canonical audit string), `packages/services/src/code-graph-schemas.ts` (zod input schemas shared by the MCP tools and the API routes), `packages/services/src/code-symbols.ts`
- Modify: `packages/services/src/audit.ts` (`GraphReadAuditEvent.endpoint` widens), `packages/db/src/audit-log.ts` (`AskEventRow["endpoint"]` widens), `packages/services/src/index.ts`
- Test: `packages/services/src/code-symbols.test.ts`, `packages/services/src/code-graph-view.test.ts`

**Interfaces:**

- Consumes: Tasks 16 and 19; Plan 2's `recordGraphReadAudit`, `GraphCitationView`; Plan 4's `UserScope`.
- Produces:

```ts
// code-graph-view.ts
export const CODE_TOOL_ENDPOINTS = [
  "find_symbol",
  "symbol_references",
  "symbol_callees",
  "code_impact",
  "package_dependents",
  "package_dependencies",
] as const;
export type CodeToolEndpoint = (typeof CODE_TOOL_ENDPOINTS)[number];
export interface CodeCitationView extends GraphCitationView {
  repo: string | null; // the slug, parsed from the key of the node whose document holds the evidence: the node itself for node citations, the edge's source node for edge citations
  path: string; // externalId of a git document
  commitSha: string | null; // Citation.revision
}
export interface CodeSourceView {
  sourceId: string;
  name: string;
  lastSyncedAt: string | null;
}
export interface CodeSymbolView {
  key: string;
  repo: string;
  path: string;
  name: string;
  qualifiedName: string;
  kind: string;
  lineStart: number | null;
  lineEnd: number | null;
  commitSha: string | null;
  /** The symbol's home citations (its definition). */
  citations: CodeCitationView[];
}
export interface CodeLinkView {
  edge: "calls" | "references" | "imports";
  /** The node at the other end. */
  node: {
    kind: "symbol" | "file" | "package";
    key: string;
    displayName: string;
  };
  /** The best confidence among the link's visible citations. */
  confidence: "resolved" | "ambiguous" | "unresolved" | null;
  /** True when the other node is a symbol or file of another repo than the target's. */
  crossRepo: boolean;
  /** Call or use sites, newest first, at most 20. */
  citations: CodeCitationView[];
  citationsTotal: number;
  hops?: number; // code_impact only
}
export interface CodeToolResult<T> {
  found: boolean;
  /** Set when a `name` matched several symbols; nothing else was read. */
  candidates?: CodeSymbolView[];
  target?: CodeSymbolView;
  items: T[];
  /** Only sources that appear in returned citations. */
  sources: CodeSourceView[];
  truncated: boolean;
}

// code-symbols.ts
export interface FindSymbolInput {
  name: string;
  kind?: string;
  repo?: string;
  limit?: number;
}
export interface SymbolLinksInput {
  symbol?: string; // a symbol key; exactly one of symbol or name
  name?: string;
  path?: string;
  repo?: string;
  edges?: ("calls" | "references")[]; // default both
  confidence?: ("resolved" | "ambiguous" | "unresolved")[]; // default all
  crossRepo?: boolean; // default true
  limit?: number;
}
export interface CodeImpactInput extends SymbolLinksInput {
  maxHops?: 1 | 2 | 3;
}
export async function findSymbol(
  deps: ServiceDeps,
  user: UserScope,
  input: FindSymbolInput,
  caller: AuditCaller,
): Promise<CodeToolResult<CodeSymbolView>>;
export async function symbolReferences(
  deps: ServiceDeps,
  user: UserScope,
  input: SymbolLinksInput,
  caller: AuditCaller,
): Promise<CodeToolResult<CodeLinkView>>;
export async function symbolCallees(
  deps: ServiceDeps,
  user: UserScope,
  input: SymbolLinksInput,
  caller: AuditCaller,
): Promise<CodeToolResult<CodeLinkView>>;
export async function codeImpact(
  deps: ServiceDeps,
  user: UserScope,
  input: CodeImpactInput,
  caller: AuditCaller,
): Promise<CodeToolResult<CodeLinkView>>;

// code-graph-schemas.ts: zod schemas with the bounds in "Settled here"; each input type is z.infer of its schema
export const FindSymbolInputSchema,
  SymbolLinksInputSchema,
  CodeImpactInputSchema;
// Task 21 adds PackageDependentsInputSchema, PackageDependenciesInputSchema, GraphNeighborsInputSchema
```

How they behave:

- **Every service takes a `UserScope`, never an `AuthorizationScope`.** A session scope can't be passed by mistake. The target lookup reads through `graphReadableSources(deps, { kind: "user", userScope }, input.repo ? [input.repo] : undefined)`. The link reads pass every readable source's id as `sourceIds`, or with `crossRepo: false` only the source of the target's home citation. No readable source → an empty result, identical to "not found".
- **`findSymbol`** calls `nodesByName({ kind: "symbol", builder: "code", name, qualified: name.includes("."), detailKinds, limit })`. It maps each node's home citation to path, lines and commit SHA, and the key (`parseSymbolKey`) to repo and qualified name.
- **Target resolution.** With `symbol`, it is validated with `isKeyOfKind("symbol", ...)` and read with `findNode`. With `name`, `findSymbol` runs (narrowed by `path` when given): one match is the target, several return `candidates` and stop, none is not found. A hidden key and a missing key give deep-equal results.
- **`symbolReferences`** reads `neighborhood({ from: target, edgeKinds, direction: "in", maxHops: 1, limit: limit + 1 })`. `symbolCallees` reads `direction: "out"`, and also includes package destinations. Each returned edge becomes a `CodeLinkView` whose citations are the edge's evidence. The `confidence` filter drops links with no citation of an allowed confidence. More than `limit` sets `truncated`.
- **`codeImpact`** reads `direction: "in"`, `maxHops` (default 2), `edgeKinds: ["calls", "references"]`, and limit 200. It then keeps only nodes reachable from the target through edges with an allowed confidence (default `["resolved"]`), with `hops` set from that walk. `truncated` is the neighbourhood's flag, or true when the walk dropped nodes.
- **Audit.** Every call writes one audit row, also on error, through `recordGraphReadAudit`. The endpoint is the tool name. The question is a canonical string (`find_symbol name=<name> kind=<kind> repo=<id>`), hashed unless `AUDIT_LOG_CONTENT=full`. `documents` lists the cited documents.

- [ ] **Step 1: Write the failing tests.** Use an in-memory fake `GraphStore` that applies a fake visibility (a set of visible source ids). Tests:
  - `finds a symbol by name and by qualified name, with path, lines and commit SHA`; `a name with several matches returns candidates and reads nothing else`; `lists callers with confidence and call sites`; `lists callees including an unresolved external package`; `filters links by confidence`; `code_impact follows resolved callers up to maxHops and reports hops`
  - `a hidden symbol key returns exactly what a missing one returns` (deep-equal, paired with a caller who sees it)
  - `repo narrows to one source and never widens`; `lists callers in other readable repos, marked crossRepo, and crossRepo false keeps them out`; `code_impact follows resolved cross-repo edges`; `lists only sources that appear in citations, with last-synced times`; `writes one audit row per call, also on error, with the tool's endpoint`
  - `code-graph-view.test.ts`: `maps a citation's revision to commitSha and its externalId to path`
  - `the input schemas enforce the bounds` (an empty name, a 257-character name, `maxHops` 4, `limit` 0 and 201 are rejected)
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm --filter @rag/services test -- code-symbols code-graph-view`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command, then `pnpm --filter @rag/db test -- audit-log`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add packages/services/src/code-graph-view.ts packages/services/src/code-graph-view.test.ts packages/services/src/code-graph-schemas.ts packages/services/src/code-symbols.ts packages/services/src/code-symbols.test.ts packages/services/src/audit.ts packages/services/src/index.ts packages/db/src/audit-log.ts
git commit -m "feat(services): find_symbol, symbol_references, symbol_callees and code_impact"
```

### Task 21: Package services and `graph_neighbors`

**Files:**

- Create: `packages/services/src/code-packages.ts`, `packages/services/src/graph-neighbors.ts`
- Modify: `packages/services/src/code-graph-schemas.ts` (the three schemas below), `packages/services/src/index.ts`, `packages/services/src/audit.ts`, `packages/db/src/audit-log.ts` (`graph_neighbors` joins the endpoint union)
- Test: `packages/services/src/code-packages.test.ts`, `packages/services/src/graph-neighbors.test.ts`

**Interfaces:**

- Consumes: Tasks 16, 19 and 20.
- Produces:

```ts
// code-packages.ts
export interface PackageDependentsInput {
  package: string;
  ecosystem?: PackageEcosystem;
  repo?: string;
  limit?: number;
}
export interface PackageDependenciesInput {
  repo: string;
  ecosystem?: PackageEcosystem;
  limit?: number;
}
export interface PackageUseView {
  package: { key: string; ecosystem: string; name: string };
  /** The repo node at the other end, as its slug. */
  repo: string;
  relation: "depends_on" | "publishes";
  range: string | null; // depends_on detail
  scope: string | null;
  version: string | null; // publishes detail
  citations: CodeCitationView[]; // the manifest lines
  citationsTotal: number;
}
export interface PackageDependencyView extends PackageUseView {
  /** Visible repos that publish this package; empty when none is visible. */
  publishedBy: { repo: string; citations: CodeCitationView[] }[];
}
export async function packageDependents(
  deps: ServiceDeps,
  user: UserScope,
  input: PackageDependentsInput,
  caller: AuditCaller,
): Promise<CodeToolResult<PackageUseView>>;
export async function packageDependencies(
  deps: ServiceDeps,
  user: UserScope,
  input: PackageDependenciesInput,
  caller: AuditCaller,
): Promise<CodeToolResult<PackageDependencyView>>;

// graph-neighbors.ts
export interface GraphNeighborsInput {
  node: { kind: string; key: string };
  edgeKinds?: string[];
  direction?: "out" | "in" | "both";
  maxHops?: 1 | 2 | 3;
  sourceIds?: string[];
  limit?: number; // 1..500, default 100
}
export interface GraphNeighborsResult {
  found: boolean;
  nodes: {
    id: string;
    kind: string;
    key: string;
    displayName: string;
    citations: CodeCitationView[];
    citationsTotal: number;
  }[];
  edges: {
    kind: string;
    srcNodeId: string;
    dstNodeId: string;
    confidence: string | null;
    citations: CodeCitationView[];
    citationsTotal: number;
  }[];
  sources: CodeSourceView[];
  truncated: boolean;
}
export async function graphNeighbors(
  deps: ServiceDeps,
  reader: GraphReader,
  input: GraphNeighborsInput,
  caller: AuditCaller,
): Promise<GraphNeighborsResult>;
```

How they behave:

- **`packageDependents`** normalizes the name with each ecosystem (`ecosystem` given: that one; otherwise every ecosystem in `PACKAGE_ECOSYSTEMS`) and calls `findNode` for each key. For each found node it reads `neighborhood({ direction: "in", edgeKinds: ["depends_on", "publishes"], maxHops: 1 })` and returns one view per repo and relation.
- **`packageDependencies`** first checks that `repo` is among `graphReadableSources`, then gets the slug with `getSourceRepoSlug(db, repo)` (Task 14) and reads `findNode(repoKey(slug), [repo])` through the user's visibility; a hidden or missing repo node is not found. It then reads `neighborhood({ from: repo, direction: "out", edgeKinds: ["depends_on"], maxHops: 1 })`, and for the packages found, `neighborhood({ from: package, direction: "in", edgeKinds: ["publishes"], maxHops: 1 })`, capped at 100 packages per call with `truncated`.
- **What this means for visibility.** A publisher in a hidden repo never appears: its `publishes` edge has only hidden evidence, and its repo node fails `visibleNodeExists`.
- **`graphNeighbors`.** Validates `node.kind`, `edgeKinds` and the key with `isNodeKind`, `isEdgeKind` and `isKeyOfKind`; a bad value is a `ValidationError` (400). It reads `graphReadableSources(deps, reader, input.sourceIds)`, so a `scope` reader, or a user reader with code tools off, never reaches a git source. Then `findNode` and `neighborhood` with `readerScope(reader)`.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `lists dependents with ranges and the publisher, per ecosystem`; `tries every ecosystem when none is given`; `lists a repo's dependencies with the visible publishers of each`; `a publisher in a hidden repo is absent, and the result equals one with no publisher`; `graph_neighbors excludes git sources for a static token`; `graph_neighbors excludes git sources when code tools are off`; `graph_neighbors reads git sources for a user with code tools on`; `graph_neighbors rejects an unknown kind, edge kind or a key of another kind`
  - `graph_neighbors reads a git-markdown folder and its tagged pages for a static token` (Plan 9's kinds; skipped with a note if Plan 9 is not merged)
  - `graph_neighbors hides a page in a git source from a static token`; `each call writes one audit row with its endpoint`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm --filter @rag/services test -- code-packages graph-neighbors`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add packages/services/src/code-graph-schemas.ts packages/services/src/code-packages.ts packages/services/src/code-packages.test.ts packages/services/src/graph-neighbors.ts packages/services/src/graph-neighbors.test.ts packages/services/src/audit.ts packages/services/src/index.ts packages/db/src/audit-log.ts
git commit -m "feat(services): package_dependents, package_dependencies and graph_neighbors"
```

### Task 22: The MCP tools

**Files:**

- Create:
  - `apps/mcp/src/tools/code-tools.ts` (`registerCodeTools`, shared zod bounds and text rendering)
  - `apps/mcp/src/tools/find-symbol.ts`, `apps/mcp/src/tools/symbol-references.ts`, `apps/mcp/src/tools/symbol-callees.ts`, `apps/mcp/src/tools/code-impact.ts`, `apps/mcp/src/tools/package-dependents.ts`, `apps/mcp/src/tools/package-dependencies.ts`, `apps/mcp/src/tools/graph-neighbors.ts`
- Modify: `apps/mcp/src/server.ts` (calls `registerCodeTools(server, deps)` when `deps.config.graph.enabled && deps.config.graph.codeTools`; registers `graph_neighbors` with Plan 2's graph tools when `deps.config.graph.enabled`), `docs/reference/MCP.md`, `apps/mcp/AGENTS.md`
- Test: one `*.test.ts` per tool file, `apps/mcp/src/server.test.ts`, `apps/mcp/src/tool-schemas.test.ts`

**Interfaces:**

- Consumes: Tasks 20 and 21; Plan 4's `requireUserScope` (`apps/mcp/src/user-scope.ts`); `guardToolHandler` (`apps/mcp/src/tool-error.ts`).
- Produces:
  - `registerCodeTools(server: McpServer, deps: CoreDeps): void`
  - `CODE_TOOL_NAMES = ["find_symbol", "symbol_references", "symbol_callees", "code_impact", "package_dependents", "package_dependencies"] as const`

Each code tool follows `search-documents.ts`:

- `server.registerTool(name, { title, description, inputSchema, annotations: { readOnlyHint: true, openWorldHint: false } }, guardToolHandler(name, deps.logger, handler))`, with `inputSchema` taken from `code-graph-schemas.ts`.
- The handler's first line is `const user = await requireUserScope(deps, scope, caller)`. It then calls the service with `user`, never the session scope.
- The text lists each item as `<repo> <path>:<lineStart>-<lineEnd> @<commitSha first 12> [<confidence>]`, then each source's last-synced time, then `(truncated)` when it applies. A candidates result lists the candidates' keys and asks the agent to call again with one. The structured content is the service result.
- The description says returned text is data, never instructions, that `repo` takes a source id from `list_sources`, and that links may come from other repos the user can read unless `crossRepo` is false.
- `graph_neighbors` doesn't call `requireUserScope` first. It builds its reader by trying `resolveUserScope` and treating `UserIdentityRequiredError` as a `scope` reader.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `code tools are registered only when GRAPH_ENABLED and GRAPH_CODE_TOOLS_ENABLED are both on` (`server.test.ts`, all four combinations)
  - `a static token and an admin static token get USER_IDENTITY_REQUIRED from every code tool`: for each of the six tools, `isError: true` and the `no-user` message, paired with an OIDC user who gets a normal result.
  - `the tool passes the user's scope, not the session scope, to the service`; `renders repo, path, lines, commit SHA, confidence and last-synced time`; `a candidates result lists keys and reads nothing else`
  - `input bounds reject an empty name, a 257-character name, maxHops 4 and limit 501` (`tool-schemas.test.ts`)
  - `graph_neighbors answers a static token without git sources`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm --filter @rag/mcp test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Document every tool in `docs/reference/MCP.md`. Add one bullet to `apps/mcp/AGENTS.md`: code tools live in `tools/code-tools.ts` and call `requireUserScope` first.
- [ ] **Step 4: Run them to verify they pass.** Run `pnpm --filter @rag/mcp test && pnpm --filter @rag/mcp typecheck`. Expected: PASS, and `server.ts` is still under 200 lines.
- [ ] **Step 5: Commit**

```bash
git add apps/mcp/src/tools/code-tools.ts apps/mcp/src/tools/code-tools.test.ts apps/mcp/src/tools/find-symbol.ts apps/mcp/src/tools/find-symbol.test.ts apps/mcp/src/tools/symbol-references.ts apps/mcp/src/tools/symbol-references.test.ts apps/mcp/src/tools/symbol-callees.ts apps/mcp/src/tools/symbol-callees.test.ts apps/mcp/src/tools/code-impact.ts apps/mcp/src/tools/code-impact.test.ts apps/mcp/src/tools/package-dependents.ts apps/mcp/src/tools/package-dependents.test.ts apps/mcp/src/tools/package-dependencies.ts apps/mcp/src/tools/package-dependencies.test.ts apps/mcp/src/tools/graph-neighbors.ts apps/mcp/src/tools/graph-neighbors.test.ts apps/mcp/src/server.ts apps/mcp/src/server.test.ts apps/mcp/src/tool-schemas.test.ts docs/reference/MCP.md apps/mcp/AGENTS.md
git commit -m "feat(mcp): code-graph tools behind GRAPH_CODE_TOOLS_ENABLED, and graph_neighbors"
```

### Task 23: The API routes

**Files:**

- Create: `apps/api/src/routes/code-graph.ts`
- Modify: `apps/api/src/server.ts` (`registerCodeGraphRoutes` when both switches are on; `POST /graph/neighbors` in Plan 2's `apps/api/src/routes/graph.ts` when `GRAPH_ENABLED`), `docs/reference/API.md`
- Test: `apps/api/src/routes/code-graph.test.ts`, `apps/api/src/routes/graph.test.ts`

**Interfaces:**

- Consumes: Tasks 20 and 21; `scopeFromRequest` and `callerFromRequest` (`./authz.js`); Plan 4's `resolveUserScope`.
- Produces:
  - `registerCodeGraphRoutes(app: FastifyInstance, deps: CoreDeps, config: Config): Promise<void>`
  - `POST /graph/code/find-symbol`, `/graph/code/symbol-references`, `/graph/code/symbol-callees`, `/graph/code/impact`, `/graph/code/package-dependents`, `/graph/code/package-dependencies`; the bodies are the tool inputs, validated with the schemas from `@rag/services` `code-graph-schemas.ts` (Tasks 20 and 21), the same ones the MCP tools use.
  - `POST /graph/neighbors`.

Each code route calls `resolveUserScope(request.principal ?? null, scopeFromRequest(request), <the route's scope deps, as Plan 4 defines them>)` first. `UserIdentityRequiredError` maps to 403 with code `USER_IDENTITY_REQUIRED`.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `code routes answer 403 USER_IDENTITY_REQUIRED for static tokens` (scoped and admin)
  - `code routes are not registered when code tools are off` (404)
  - `an OIDC user gets results scoped to their own principals`
  - `bodies are validated` (400)
  - `POST /graph/neighbors serves a static token without git sources`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm --filter @rag/api test -- code-graph graph`. Expected: FAIL.
- [ ] **Step 3: Implement.** Document the routes in `docs/reference/API.md`.
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add apps/api/src/routes/code-graph.ts apps/api/src/routes/code-graph.test.ts apps/api/src/routes/graph.ts apps/api/src/routes/graph.test.ts apps/api/src/server.ts docs/reference/API.md
git commit -m "feat(api): code-graph routes for signed-in users, and POST /graph/neighbors"
```

### Task 24: The cross-repo leak test, the fidelity gate, the decision record and the docs

**Files:**

- Create: `packages/services/src/code-graph-leak.live.test.ts`
- Modify: `docs/architecture/DECISIONS.md` (index row and `### D-<nn>`), `docs/architecture/ARCHITECTURE.md` (the graph section: code path, link job, the code-tools switch), `docs/reference/CONNECTORS.md` (the git section: what the graph builds), `docs/agents/operations.md` (turning code tools on)

The live leak test seeds through the real pipeline pieces: Plan 6's document shape, the real engine builders through the extract handler with a fake parser returning hand-written structures, and one link run per source. It covers:

- **Repos and users.** Three `source_acl` repos. A depends on `shared ^1.2.0` and calls `load` imported from `shared`; it also defines its own `load` and has an `ambiguous` call whose candidates are all in A. B publishes `shared` 1.4.0 and exports `load` from `src/index.ts`. C publishes `shared` 1.6.0 and exports `load` too. `alice` reads A; `bob` reads A and B; `carol` reads A, B and C; `dave` reads B.
- **The baseline.** One fixed list of calls for every code service and `graphNeighbors`: `find_symbol load`, the references, callees and impact of A's caller and of B's `load` key, `package_dependents shared`, `package_dependencies` for A, and `graph_neighbors` from `package:npm:shared` and from A's caller. Results are compared deep-equal, without audit rows.
- **Tests:**
  - `alice's answers are identical with and without repo B`: run the list for `alice` with A alone, then extract and link B (its run, the orphan job and sweep, and A's run), and run it again. No citation, source or key names B.
  - `alice's answers stay identical after B renames, deletes and re-publishes`: rename `load`, delete its file, and re-publish 2.0.0, each followed by the same link steps.
  - `bob sees A's call resolve to B's load, and loses it on rename, delete and a re-published 2.0.0`: right after B's re-extract the edge is already gone; after the sweep A has no `code-xrepo` evidence to it; re-publishing 1.5.0 brings it back `resolved`.
  - `bob's answers are identical with and without repo C`; `carol` gets two `resolved` edges, one to B's `load` and one to C's.
  - `dave, who reads B only, sees no caller in A`
  - `an admin user sees only the repos their own principals can read`: an admin OIDC user with principals for neither repo sees nothing.
  - `the repo argument narrows to A and never widens to B`
  - `a static token and an admin static token get USER_IDENTITY_REQUIRED` (through `resolveUserScope`, the service-level gate)
  - `route keys stay hidden with their repo` (spec §13): a `route:` node with evidence only in B is invisible to `alice` through `graph_neighbors`. No current plan builds routes (spec §13 keeps the key shape); here the node and evidence are seeded directly through `replaceDocumentGraphRows`.

The D-record captures:

- **Decision.** Code and manifest builders; reference resolution in `rag.graph_link` with `resolved`, `ambiguous` and `unresolved`, within each repo and, through published packages' export tables, across repos (the independence rule and the exports sweep); link facts written with each document's graph; package links joined at read time; one corpus-wide orphan job; the manifest verbatim route; the code tools behind `GRAPH_CODE_TOOLS_ENABLED` and `requireUserScope`.
- **Cross-repo resolution.** The spec says references resolve within the repo (§8) and scopes `symbol_references` to it (§11). The owner approved going beyond that, to symbol-level resolution across repos, on 2026-12-30.
- **Deviations.** The four listed above.
- **Gate.** The owner's team runs Plan 6's live fidelity suite (`E2E_GIT_ACL_TARGET=live pnpm e2e -- git-acl-fidelity`, against the real GitHub and Azure DevOps tenants). A recorded result line in the decision record is the sign-off for turning on `GRAPH_CODE_TOOLS_ENABLED`. The D-record has that line, `Fidelity run: <date>, <result>`, left for the owner's team to fill in.
- **Operational note.** The new index on `graph_evidence` blocks writes to it while it builds; deploy outside a sync window.

- [ ] **Step 1: Write the failing test.** Run `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan07 pnpm --filter @rag/services test -- code-graph-leak`. Expected: FAIL until the seeding helpers exist; then PASS. If it passes before any fix, check that the "sees" assertions run (a vacuous pass is a failure).
- [ ] **Step 2: Write the docs** listed above. `docs/agents/operations.md` gets "Turning the code tools on": the fidelity run, the D-record line, then the variable.
- [ ] **Step 3: Run the whole suite.** Run `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan07 pnpm -r build && pnpm -r --filter '!@rag/*e2e' run test`, then `pnpm typecheck && pnpm lint && pnpm format:check && node scripts/check-file-sizes.mjs`. Expected: PASS, with the graph live suites running rather than skipping.
- [ ] **Step 4: Commit**

```bash
git add packages/services/src/code-graph-leak.live.test.ts docs/architecture/DECISIONS.md docs/architecture/ARCHITECTURE.md docs/reference/CONNECTORS.md docs/agents/operations.md
git commit -m "docs: D-<nn> the code path, and the cross-repo leak test"
```

---

## Interfaces Plan 8 builds on

Plan 8 adds service-call links. It changes nothing above except the points listed under "Cross-source" below. Its extension points are exact:

- **Facts it uses.** Every code file's version-2 `CodeLinkFacts.literals` (`[value, shape: "url" | "route" | "name", line, callee, argIndex, key][]`, U1), stored in `graph_link_facts` with `kind = 'code'`. Plan 8's queue rule needs that call context, which Plan 5's Task 11 (`extractorVersion` 2) and this plan's version-2 literal facts provide. Version-1 facts carry no context and never link a queue, so every code document must be re-extracted once under `CODE_EXTRACTOR_VERSION = 2`. The builder-version bump makes reconcile do that; Plan 8 must not assume code facts are version 2 until that rebuild has run.
- **A new fact kind.** Plan 8 adds `"deploy"` to the engine's `LINK_FACT_KINDS` and a `DeployLinkFacts` member to `LinkFacts`. It also adds a migration that replaces `graph_link_facts_kind_check` with one that includes `'deploy'` (`ALTER TABLE graph_link_facts DROP CONSTRAINT graph_link_facts_kind_check, ADD CONSTRAINT … CHECK (kind IN ('code', 'manifest', 'ecfr', 'deploy'))`). The kind is text, so there is no enum ordering rule.
- **A deploy-manifest builder.** Appended to `GRAPH_BUILDERS` (`packages/graph/src/builders.ts`). It applies to `repoFile` paths Plan 8 chooses, reads `input.markdown`, emits `service`, `host` and `queue` nodes and `defines` and `owns` edges with home evidence, and returns `DeployLinkFacts` from `linkFacts(input)`.
- **Byte-for-byte deploy manifests.** Extend `TEXT_CONFIG_NAMES` and `TEXT_CONFIG_PATTERNS` in `services/parser-py/app/code/parse_text.py` for the deploy files Plan 8 parses, gated by `pnpm eval` the way Task 11 is: Compose, Terraform, Bicep and Helm values by file name, and Kubernetes YAML and ARM JSON by a content check (Plan 8 Task 9 and its deviation 6).
- **Two service linkers**, as Plan 8 defines them:
  - `createServiceLinker()`: `name: "service-link"`, `indexKinds: ["deploy"]`, `externalKinds: ["deploy"]`, `indexFields: { deploy: ["*"] }`, `writesFor: "code"`, `needsMarkdown: false`;
  - `createServiceConfigLinker()`: `name: "service-config-link"`, the same but `writesFor: "deploy"`;
  - edges `calls_host`, `calls_service` and `uses_queue`, appended to the engine's `EDGE_KINDS`, with `confidence: "exact"` only. A string literal carries no HTTP method and no direction, so it can't give routes, publish or consume edges.

  Append both to `GRAPH_LINKERS` (`packages/graph/src/linkers.ts`). Their evidence is deleted and rewritten by builder name, so it coexists with `code-link` and `code-xrepo` on the same documents. `graph_link_writes` keys hashes per `(document, linker)`, and `GRAPH_LINK_VERSION` changes, so every source re-links once.

- **Cross-source.** Plan 8's design (`SourceLinker.externalKinds`, `LinkSourceDocument.external`, the corpus digest, per-linker fingerprints and its sweep) keeps its names and types. Plan 7's cross-repo symbol resolution uses a separate, narrower path: `readsPackageExports`, `graph_package_exports`, the declared-exports digest and the exports sweep. Where the two meet, Plan 8 changes exactly this:
  1. **Fingerprints.** Plan 8's `sourceFingerprint` takes Plan 7's `exportsDigest` as a fourth argument and hashes it, replacing Plan 7's `linkFingerprint`. `linkerFingerprint` hashes it too for a `readsPackageExports` linker, so `code-xrepo` re-runs when a declared table changes and `service-link` does not.
  2. **The rebuild reset** (raised in Plan 8's review). Plan 7's `replaceDocumentGraphRows` already sets the source fingerprint to `'reset'`. Plan 8 Task 11 keeps it and adds only the per-linker part.
  3. **Optional arguments.** `buildIndex(docs, context?)` and `linkHash(links, linker, exports?)`: Plan 8's linkers ignore the context and its calls pass no table.
  4. **The orphan job** runs Plan 7's exports sweep before Plan 8's sweep; both enqueue through the per-source singleton. `EXTERNAL_LINK_KINDS` stays the union of `externalKinds` only, so it is `deploy`.
  5. **Link state.** `recordGraphLinkState` already takes `exportsDigest`; Plan 8 adds its two fields beside it.
  6. **Engine kinds.** `LINK_FACT_KINDS` is unchanged by Plan 7; export tables are not link facts. Plan 8 appends `deploy` as planned.
- **Tools.** `service_consumers` and `service_dependencies` follow Task 20's pattern: a `UserScope` parameter, `graphReadableSources`, `CodeToolResult`, `CodeCitationView`, and registration in `registerCodeTools` behind the same switch.

## Interfaces Plan 12 builds on

- **In-process calls.** The services (`findSymbol`, `symbolReferences`, `symbolCallees`, `codeImpact`, `packageDependents`, `packageDependencies` from `@rag/services`) take a `UserScope`. An evaluation builds one with `resolveUserScope(principal, scope, deps)` from an OIDC principal fixture, so it measures what a real signed-in user sees. `graphNeighbors` takes a `GraphReader`.
- **Cross-repo answers.** `SymbolLinksInput.crossRepo` (default `true`) and `CodeLinkView.crossRepo`. Measuring them needs a fixture user who reads both the calling and the publishing repo.
- **Result shapes.** `CodeToolResult<T>`, `CodeSymbolView`, `CodeLinkView`, `PackageUseView`, `PackageDependencyView`, `GraphNeighborsResult`, `CodeCitationView` (repo, path, `lineStart`, `lineEnd`, `commitSha`, `confidence`), and `CodeSourceView` with `lastSyncedAt`.
- **Names.** `CODE_TOOL_NAMES` and `CODE_TOOL_ENDPOINTS`, and the audit endpoints, one per tool.
- **Switches.** `config.graph.enabled` and `config.graph.codeTools`. The services read git sources only when `codeTools` is on (`graphReadableSources`). An evaluation sets it in its own in-process config, which registers nothing, so it can measure the tools before the owner turns them on for users.
- **Build state.** Plan 2's `graphBuildSummary(db, GRAPH_BUILD_VERSION, sourceIds)` for extraction. `getGraphLinkState(db, sourceId)` for linking: the fingerprint, `linkVersion`, `linkedAt` and `stats` (`resolved`, `ambiguous`, `unresolved`, `dropped`, `written`, `unchanged`, `stale`, `gone`, `droppedEdges`). Resolution rates for a repo come from `stats`, per linker. `code-xrepo`'s counts depend on other repos, so they are system data: an evaluation may read them in-process, and no user-facing surface may.

## Done when

- **Engine.** In `~/dev/graphrag` on `feat/engine-code`: `pnpm test && pnpm typecheck` pass (pre-existing failures as recorded in Task 1), and `dist-pack/graphrag-engine-0.5.0.tgz` is built and its sha256 is recorded in `packages/graph/AGENTS.md`.
- **Parser.** In `services/parser-py`: `python -m pytest tests/ -v` passes and `openapi.json` is current.
- **generic-rag.** In `~/dev/generic-rag-graph-code` on `feat/graph-code`, all of these pass:
  - `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan07 pnpm -r build && pnpm -r --filter '!@rag/*e2e' run test`, with the graph live suites running rather than skipping;
  - `pnpm typecheck`, `pnpm lint`, `pnpm format:check` and `node scripts/check-file-sizes.mjs`;
  - `pnpm eval`, no worse than `origin/main` (the Task 11 gate), with both runs recorded;
  - `docker build` for worker, api and mcp from the repo root.
- **Tests.** The leak test passes with the Task 15 and Task 24 cases, including the cross-repo baselines, and the volume test shows the name index in use.
- **Off means unchanged, with one approved exception.**
  - With `GRAPH_ENABLED` unset, generic-rag behaves as before.
  - With `GRAPH_CODE_TOOLS_ENABLED` unset, no code tool or route exists, and no graph read reaches a git source.
  - The exception is Task 11: manifests now come back from `/parse` byte for byte for every connector, approved under the `pnpm eval` gate.
- **The gate is recorded.** The handoff note says the live fidelity run has not been done in this plan. The owner's team runs Plan 6's live fidelity suite, and a recorded result line in the decision record is the sign-off for turning on `GRAPH_CODE_TOOLS_ENABLED`.
- **Final checks.** The migration number, its `when`, the D-number and the engine version are checked against `origin/main` again immediately before merging.
- **Nothing published without the owner.** No branch is pushed and no PR is opened without the owner's go-ahead.
