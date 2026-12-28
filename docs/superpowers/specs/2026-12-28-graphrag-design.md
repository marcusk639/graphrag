# GraphRAG for generic-rag: design

- **Status:** approved by the owner, 2026-12-28; revised after the plan review the same day (users behind a switch; knowledge bases)
- **Date:** 2026-12-28
- **Repos touched:** `~/dev/graphrag` (new engine), `~/dev/generic-rag` (host), and a new repo split out of `generic-rag/services/parser-py`
- **Supersedes:** generic-rag decision D-36 ("Graph RAG (phase 1): rejected for phase 1", 2026-06-21), once this design is approved

## Contents

1. Intent and why
2. Who it serves
3. Goals, non-goals, anti-goals
4. Constraints
5. Approaches
6. Architecture
7. Graph data model
8. Builders
9. Build flow
10. Visibility rules
11. Agent tools
12. Parser split
13. Evaluation
14. Build order
15. Decision log
16. Left to the builder

---

## 1. Intent and why

We want a graph-augmented retrieval layer that is as generic as possible, fits the enterprise AI platform, and plugs into generic-rag.

The platform research (`enterprise-ai-platform/ARCHITECTURE.md`, `REPORT.md` §5.8) put GraphRAG off until a 2028 evaluation gate. The owner is building it now anyway, in their words: "because i want to and because it could be useful sooner than we thought."

So the design has two jobs:

- be useful now;
- be able to run the platform's §9.7 gating experiment (graph against hybrid search with reranking, on real queries) so the deferral can be revisited with evidence.

The research also shows where graphs actually pay off: in data that already has a graph shape. Examples are code, regulations with cross-references, and people and threads in mail. Graphs built by an LLM over general prose often cost far more than hybrid search and do no better. The design therefore leads with **deterministic** graph building and makes LLM extraction opt-in, with a budget.

## 2. Who it serves

1. **Coding agents.** This is the primary audience. The org has many repos, and an agent usually works inside one of them. The agent needs answers that plain vector RAG handles badly:
   - What calls this?
   - Which repos depend on this package?
   - Which service consumes this endpoint or queue?
   - Where is this symbol defined?

   The answers must be exact and cite repo, file and line.

   **Size (owner):** under about 200 repos, hosted on GitHub (Enterprise Cloud) and Azure DevOps, indexed on the default branch only. That is small enough to store every symbol, call site and reference, not just definitions and imports.

   **Who sees which repo (owner):** a caller sees a repo only if the git host lets that caller read it. Repo permissions are mirrored from GitHub and Azure DevOps (§6, item 4), and the code tools don't ship before that mirroring works.

2. **Cross-document questions over eCFR and SharePoint.** These include:
   - multi-hop questions, such as "what does §4.10 refer to, and what do those sections require?";
   - whole-corpus ("global") questions, such as "what are the main themes across this site?".

Graph results reach agents through MCP tools, and reach users through `ask` (web and Teams) **behind a switch** that an admin turns on per knowledge base. It is off by default, so `ask` is unchanged until someone turns it on (owner decision, 2026-12-28; it replaces the earlier agent-only choice). The §13 evaluation decides where turning it on is worthwhile.

**Knowledge bases.** Several knowledge bases run side by side, each backed by its own sources. Today a knowledge base is generic-rag's existing concept: a set of sources, either fixed per consumer (`CONSUMER_KNOWLEDGE_BASES`, which narrows every caller of that consumer in `resolveAuthorizationScope`) or picked by the user per request. The graph follows both through the caller's scope and the per-request source pick (§10), so an answer from one knowledge base never draws on another's sources. A first-class knowledge base (named, switchable, with its own prompt, sources and evaluation set) is planned as separate generic-rag work with its own design (owner). Because the graph keys everything by source, a first-class knowledge base maps onto it as a set of sources without graph changes.

## 3. Goals, non-goals, anti-goals

**Goals**

- An agent can make one MCP call and get exact cross-repo answers, citing repo, file and line, for:
  - package dependencies;
  - service-to-service calls;
  - symbol definitions and references within a repo.

  Definitions, imports and package links are exact. Symbol references are resolved by name within a repo, so each one carries a resolution confidence (§8), and §13 scores them separately.

- eCFR cross-references and defined terms become traversable edges.
- The engine is generic:
  - graph building is keyed by content type, not by connector;
  - any future generic-rag source can gain graph features through the metadata or prose builders without engine changes.
- The parser becomes a standalone, versioned service that both systems use. Python stays confined to it.
- The graph can be compared head-to-head with hybrid search plus reranking on the same questions (§13).

**Non-goals (this phase)**

- Changing the `ask` answer path for any knowledge base where the graph switch is off, or the Teams and web experience beyond graph-backed citations.
- Symbol-level links _across_ repos (SCIP-style). This comes in a later phase. Cross-repo links in this phase are package dependencies and service calls only.
- A graph visualization UI.
- Whole-collection summaries over mail.
- A separate graph database such as Neo4j or Apache AGE.

**Anti-goals.** Each of these would make the work a failure even if it technically ran:

- A graph query returns anything the caller could not get through regular search. This covers source ACLs, sensitivity labels, quarantine and lifecycle status.
- The graph goes stale silently. Every answer shows when its source was last indexed, and for code, the commit SHA.
- Unbounded cost, per query or per build. Every LLM step has a budget, and graph work never slows down or fails regular indexing.

## 4. Constraints

- **Deployment.** Azure Government (FedRAMP High, IL5), sovereign clouds and air-gapped environments, with workload identity.
  - Postgres is Azure Flexible Server 16.
  - Its extension allowlist is `VECTOR, PG_TRGM, UUID-OSSP` (`generic-rag/infra/azure/terraform/infra/postgres.tf`).
  - Adding an extension means a new approval in every boundary.
- **generic-rag rules (from its `AGENTS.md`).**
  - Python is allowed only in the parser service.
  - Cross-package contracts live in `@rag/core`.
  - Services are transport-agnostic and live in `@rag/services`.
  - All database access goes through `@rag/db`.
  - Wiring goes through `@rag/runtime` (`buildCoreDeps`, `bootCore`).
- **generic-rag's compliance stack.** Each document passes through the following before it is indexed (`packages/ingestion/src/pipeline.ts`):
  - structural exclusion;
  - identifier redaction;
  - an optional semantic content scanner;
  - the content screen;
  - the sensitivity-label gate.

  Retrieval then applies four mandatory filters:
  - the source ACL (`enforcedSourceIds`);
  - `lifecycle_status = 'active'`;
  - `servableDocumentPredicate` (labels and quarantine) (`packages/db/src/hybrid-search.ts`, `label-enforcement.ts`);
  - on `origin/main`, the per-document ACL filter `aclPredicate(aclPrincipals)` (D-39, `acl-enforcement.ts`).

  The graph must inherit all of this without copying it.

- **Redaction happens after parsing.** `ingestOne` parses (step 1) before it redacts (step 1b). So anything the parser derives from raw bytes, including tree-sitter output, is **unredacted** and must never be stored in the graph. Everything the graph stores is derived from the redacted text (see §9 and §12).

- **Unlabelled code.** The label gate refuses a file unless it is known to carry no label (`packages/ingestion/src/label-gate.ts:71`, `pipeline.ts:437`). Git files have no Purview label, so the git connector reports every file as `unlabelled`, and git sources must not be configured to require file labels.
- **Line numbers survive storage.** Citations use the stored, redacted text. That text must match the source file line for line: the parser's plain-text path and the redaction pack must never add or remove lines in code. This is a tested invariant, not an assumption.
- **LLM calls.** Every LLM call goes through generic-rag's existing generator and provider configuration, so egress policy, sensitive-data screening, generation credentials and the audit log apply. Text sent to a model is screened first.
- **Baseline branch.** Target generic-rag's `origin/main`, which already has per-document ACLs (D-39) and in-VNet image builds (D-44). The local checkout is on an older feature branch, so don't use it as the baseline. The unmerged multi-knowledge-base branch changes how MCP callers are scoped. The graph takes the same scope object the retriever takes, so if that branch merges, its scoping reaches the graph without graph-specific changes. (My call.)
- **Image builds.** Under D-44, images are built by ACR Tasks inside the VNet from the generic-rag repo. `rag-parser` needs the same kind of in-boundary build from its own repo.
- **Only generic-rag hosts this.** `~/dev/rag-system`, the older project named in this repo's `CLAUDE.md`, is not a consumer of the engine or `rag-parser`. That `CLAUDE.md` gets corrected.
- **Concurrent work.** Another session currently holds a lease on the generic-rag checkout. Build work there goes in a separate git worktree.

## 5. Approaches

### 5.1 Where the graph lives (owner picked C)

|       | Approach                                                                                           | Trade-off                                                                                                     |
| ----- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| A     | Standalone GraphRAG system with its own ingestion, database and API                                | Fully independent, but it duplicates connectors, parsing and the whole compliance stack.                      |
| B     | Build everything inside generic-rag                                                                | Tightest fit, but nothing is reusable outside generic-rag. It also reopens D-36 inside that repo's own scope. |
| **C** | **The generic engine lives in the graphrag repo, and generic-rag hosts it through a thin adapter** | **Reusable engine, with the host's ingestion, storage and permissions. The cost is two repos to version.**    |

### 5.2 How C connects (my recommendation, which the owner accepted)

|        | Option                                                                                                                                                                                      | Trade-off                                                                                                                                                                          |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **C1** | **The engine is a library with a storage interface. generic-rag stores the graph in its own Postgres, builds it in its own worker, and serves it through its own services and MCP server.** | **Label tightening, quarantine, purges and ACLs reach the graph automatically. The engine must stay ignorant of labels and ACLs.**                                                 |
| C2     | graphrag runs as its own service with its own database, and generic-rag calls it                                                                                                            | Cleanest separation, but the graph would never see a label tightening or a quarantine unless all of that logic is duplicated and kept in step. That rules it out on this platform. |

### 5.3 Graph store (my call)

I picked plain Postgres tables in generic-rag's database, queried with SQL and recursive CTEs.

- **Apache AGE was rejected.** It needs a new extension approval in every government boundary, and its Cypher queries can't reuse the SQL permission filter.
- **Neo4j was rejected.** It is a second datastore to accredit and secure, and it sits outside the permission filter.

The traversals we need are shallow (one to three hops), which recursive CTEs handle well.

### 5.4 How results reach users (owner first picked agent-only, then changed to users too, behind a switch)

|                                           | Option                                                                               | Trade-off                                                                                     |
| ----------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Agent-only first                          | New MCP tools. `ask` stays unchanged until the evaluation shows the graph helps.     | Safe, and the comparison stays clean. Teams and web users get nothing from the graph yet.     |
| **Fed into `ask` behind a per-knowledge-base switch (chosen)** | **Teams and web users get multi-hop answers sooner. Off by default.** | **The answer path changes before there is evidence it helps, wherever an admin turns it on. The evaluation runs both ways per knowledge base to show where it helps.** |

## 6. Architecture

```
                    ┌────────────────────────────── generic-rag ──────────────────────────────┐
 git / SharePoint / │ connectors ──► ingestOne: parse ─► redact/label gate ─► upsert ─► chunk ─► embed ─► chunks
 eCFR / mail …      │                    │ (rag-parser)                        │                        │
                    │                    │                                     ▼ enqueue (hash changed)
                    │                    │                          rag.graph_extract (per document)
                    │                    │                                     │  uses @graphrag/engine builders
                    │                    │                                     ▼
                    │                    │                          graph tables in @rag/db (FK → documents)
                    │                    │                                     ▲
                    │   after a source sync: rag.graph_link (cross-source), rag.graph_summarize (per source)
                    │                                                          │
                    │   @rag/services graph.ts ◄── visibility = the same predicate as hybrid search
                    │          ▲                                                │
                    │   apps/mcp: graph tools        apps/api: graph routes     │
                    └──────────────────────────────────────────────────────────────────────────┘
```

**Components**

1. **`rag-parser`.** A new repo, created by moving `generic-rag/services/parser-py` out. Details in §12.
2. **`@graphrag/engine`.** TypeScript, in the graphrag repo, published as a versioned npm package. It contains:
   - the graph model types (node kinds, edge kinds, node keys);
   - the builders (§8), as pure functions from a parsed document plus its metadata to nodes, edges and evidence;
   - cross-source link resolution (for example, matching a package name to the repo that publishes it);
   - traversal planning for each query type;
   - community detection and summary prompts;
   - a `GraphStore` interface that the host implements;
   - a `GraphLlm` interface that the host implements using its own generator.

   It has no database driver, no HTTP layer, and no knowledge of labels or ACLs. Queries take a visibility handle that the host fills in.

3. **generic-rag `packages/graph`.** The adapter. It:
   - implements `GraphStore` with SQL in `@rag/db` (the schema and queries live in `@rag/db`, as the rules require);
   - implements `GraphLlm` on the existing generator;
   - registers the worker job handlers;
   - exposes `@rag/services` functions to the MCP server and the API.
4. **A general git connector.** The existing `git-markdown` connector reads a local clone and filters by extension. It grows into a `git` connector that:
   - clones or fetches the default branch from a remote URL, using workload identity or a Key Vault secret. GitHub (Enterprise Cloud) and Azure DevOps come first; the host-specific parts sit behind a per-host plug-in;
   - respects `.gitignore`;
   - skips vendored, generated and binary files;
   - records the commit SHA on each document;
   - **mirrors repo read permissions** into D-39's per-document access lists (below).

   One repo is one source. An admin still grants the source, as today. On top of that, the source carries **one access list for the whole repo**, copied from the git host, and the permission filter checks it.

   **Repo permission mirroring (owner decisions: mirror host permissions; one list per repo. The mechanics are my calls):**

   - **A per-source access list extends D-39 (owner approved).** D-39 stores an access list per document, which for code would mean about 300k files × hundreds of readers and one host call per file per refresh. Instead, a source can be in a new `source_acl` mode with its entries in a `source_acl_entries` table. `aclPredicate` gains one branch: a document whose source is in `source_acl` mode is served when the caller's principals intersect that source's entries. A `source_acl` source with zero entries matches no scoped caller (fail closed, as in D-39). This needs a new generic-rag decision record beside D-39, and its own tests.
   - **Principals are the same as D-39:** `user:<oid>`, `group:<oid>` and `tenant:<tid>`, using Entra object IDs. Caller principals are resolved exactly as they are today, through Graph `transitiveMemberOf`.
   - **GitHub, by repo visibility,** read from the API on every refresh, so it doesn't matter which repos are internal and which are private:
     - **private:** the repo's collaborators with `affiliation=all` (direct grants, teams and the org's base permission), each mapped to an Entra object ID through the SCIM `externalId` (Enterprise Managed Users) or the SAML identity's `nameId` resolved via Graph;
     - **internal:** every enterprise member, stored as one entry for an Entra group that holds the enterprise's members, not as thousands of users;
     - **public:** `tenant:<tid>`.
   - **Azure DevOps.** Read the effective `Read` permission on the repo from the Git Repositories security namespace, including what it inherits from the project. Entra-backed groups and users (origin `aad`) are stored by their Entra object ID. Azure DevOps-local groups are expanded into their members and never stored.
   - **Azure DevOps deny entries.** Deny beats allow in Azure DevOps, and the access list can only store allows. When any deny entry applies to a repo, the connector expands the allowed groups into users and removes the denied users and members of denied groups. If that can't be fully resolved, the repo gets zero entries.
   - **Fail closed.** A permission read that fails, or a user who can't be mapped to Entra, is left out. A repo whose read fails entirely gets zero entries, so nobody scoped sees it until a later read succeeds.
   - **Freshness.** `rag.refresh_acls` is already generic: it calls the connector's `readAcl` (`apps/worker/src/handlers/refresh-acls.ts`). It gains a per-source path, so the git connector reads each repo's permissions once per run. A revoked repo grant stops being served after the next run, the same bound SharePoint has.
   - **Fidelity test.** The D-39 fidelity suite gains git cases: a direct grant, a team grant, the org base permission, an internal repo, an unmapped user, an Azure DevOps deny entry, a failed read and a revoked grant. Each is checked on every search and graph read path.

   **How callers authenticate (owner asked for user sign-in, with static tokens still supported; the design is my call):**

   - **Coding agents used by a person sign in as that user with Entra** (OAuth authorization code with PKCE, a client app pre-registered in Entra). generic-rag already does most of this on `origin/main`: it validates Entra tokens and reads `oid` (`packages/core/src/oidc-auth.ts`), maps an agent's OAuth client to a consumer (`OIDC_CONSUMER_MAP`), and with `OIDC_USER_GRANTS=true` gives an agent acting for a user that user's own source grants (`packages/services/src/authz.ts`). What's missing, and what the MCP server adds, is what the MCP authorization spec and Microsoft's Entra guidance require: a protected-resource metadata document at `/.well-known/oauth-protected-resource`, a `WWW-Authenticate` header pointing to it on 401, and checks of the token's `scp` and tenant. This is the only path to repo-mirrored code.
   - **This is not an on-behalf-of exchange.** The server never calls GitHub or Azure DevOps as the user (permissions are mirrored ahead of time), and group lookups use the server's own app credentials. An OBO exchange is added only if a later tool must call another service as the user.
   - **Headless agents** (CI, scheduled jobs) use a workload-identity app token from a managed identity, not a static secret. An admin grants such an app specific repos explicitly, as an entry on the repo's access list.
   - **Static tokens keep working** for everything they reach today. They carry no user, so they reach no repo-mirrored code. Code tools also don't let an admin static token bypass repo permissions, so one leaked ops token can't read every private repo. A caller without a user identity gets an explicit "no user identity" error from code tools, never an empty result.

5. **Worker jobs.** New pg-boss jobs `rag.graph_extract`, `rag.graph_link` and `rag.graph_summarize`, following the pattern of `JOB_NAMES` in `packages/ingestion/src/queue.ts`.
6. **MCP tools and API routes** (§11).
7. **Decision record.** A new generic-rag decision that supersedes D-36 and links to this document.

## 7. Graph data model

All tables live in generic-rag's database and are defined in `@rag/db`. The names below are proposals.

| Table                     | Purpose                                                    | Key columns                                                                                                                                  |
| ------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `graph_nodes`             | One row per real-world thing, shared across sources        | `id`; `kind`; `key` (unique per kind); `display_name`                                                                                        |
| `graph_edges`             | A typed relationship between two nodes                     | `id`; `src_node_id`; `dst_node_id`; `kind`; unique on (`src`, `dst`, `kind`)                                                                 |
| `graph_evidence`          | Why a node or edge exists, and where it is stated          | `node_id` or `edge_id`; `document_id` (FK, `ON DELETE CASCADE`); location (line range, section, chunk ordinal); `builder`; `builder_version` |
| `graph_descriptions`      | Descriptive text about a node, **per supporting document** | `node_id`; `document_id` (FK, cascade); `text`                                                                                               |
| `graph_summaries`         | Community summaries, one set **per source and ACL group**  | `id`; `source_id`; `acl_group_key`; `level`; `text`; `member_node_ids`                                                                       |
| `graph_summary_documents` | The documents a summary was written from                   | `summary_id`; `document_id` (FK, cascade)                                                                                                    |
| `graph_build_state`       | Change detection                                           | `document_id`; `content_hash`; `engine_version`; `status`; `cost_tokens`                                                                     |

**Rules**

- **Node keys are stable and readable.** Examples:
  - `package:npm:@rag/core`
  - `symbol:<repo>:<path>#<qualified name>`
  - `route:<host>:GET /v1/sources` (keyed by host, not service name: which service owns a host is a separate edge with the manifest's own evidence, so a caller who sees only a call site never learns the other repo's service name)
  - `queue:<name>`
  - `cfr:38:4.10`
  - `person:<email>`
- **No orphans.** When a document is deleted or purged, the cascade from `documents` removes its evidence. The foreign keys from evidence to nodes and edges are `RESTRICT`, not cascade, so cleanup can never delete evidence an extract job has just written. Orphan cleanup runs in `rag.graph_link`, deletes only nodes and edges with no evidence, and retries on a conflict.
- **No merged descriptions.** Text about a node is never merged across documents in storage. Merging would mix content the caller may not be allowed to see.

## 8. Builders

A builder is chosen by content type, not by connector, and is versioned. Raising a builder's version re-runs it.

| Builder                       | Input                                                                                                                                                                        | Output                                                                                                                                                             | LLM?               |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| **Code**                      | Tree-sitter structure from `rag-parser`                                                                                                                                      | Files, modules, classes and functions (definitions with line ranges); imports; **every** in-repo reference and call site, each with its line                       | No                 |
| **Manifests**                 | `package.json`, `pom.xml`, `*.csproj`, `go.mod`, `requirements.txt` / `pyproject.toml`                                                                                       | Repo **publishes** package; repo **depends on** package (with version range)                                                                                       | No                 |
| **Service calls**             | OpenAPI specs; route definitions; HTTP client calls; queue publish and consume calls; SQL table names; **deploy manifests** (Terraform, Helm, Container Apps, pipeline YAML) | Service **exposes** route; code **calls** route; **publishes** or **consumes** queue; **reads** or **writes** table                                                | No                 |
| **eCFR**                      | Section hierarchy from the existing govinfo XML connector; "§" references in the text; definitions sections                                                                  | Section hierarchy; section **cites** section; term **defined in** section; section **uses** term                                                                   | No                 |
| **Connector metadata**        | `DocumentMetadata` and its `extra` fields                                                                                                                                    | SharePoint and Drive: person **authored** document, folder hierarchy. Mail: sender and recipients, thread **reply-to**. git markdown: page hierarchy, tags, links. | No                 |
| **Prose** (opt-in per source) | Redacted markdown chunks                                                                                                                                                     | LLM-extracted entities and relationships, with evidence pointing at a chunk                                                                                        | Yes, with a budget |

**Builder details**

- **Languages.** The code builder starts with TypeScript/JavaScript, Python, Java, C# and Go (my call). It uses tags-style tree-sitter queries, which are the same across bindings, so adding a language means adding a grammar plus a query file.
- **Reference resolution.** Tree-sitter tag queries give names, not resolved targets. A per-repo pass in `rag.graph_link` resolves each reference to a definition by name, import path and scope, and records a confidence (`resolved`, `ambiguous`, `unresolved`). It re-runs for the whole repo after any file in it changes, so a rename in one file updates references in the others.
- **Service-call matching.** The deploy manifests in the indexed repos are the source of truth for which host, URL or queue belongs to which service (owner). The builder reads them into `service` nodes that **own** hosts and queues. A call site that resolves to an owned host or queue, directly or through a config value the manifest sets, gets `confidence: exact`. OpenAPI specs make the route itself exact. A call that matches no manifest falls back to naming patterns and gets `confidence: pattern`. Tools always show the confidence. Package-dependency links stay exact either way.
- **eCFR references to unindexed sections.** A cross-reference to a section that isn't indexed creates a node with no document evidence of its own. It stays visible only through the citing section's evidence, and tools mark it `not indexed`.
- **Prose budget.** The budget has two parts:
  - a token cap per source per run;
  - a cap per document.

  When a cap is reached, extraction stops, the shortfall is recorded in `graph_build_state`, and the job still completes. The source config switch defaults to off.

- **Matching entities across sources** starts with exact keys only: email addresses, package names, CFR section numbers and route paths. There is no fuzzy or LLM entity merging in this phase.

## 9. Build flow

1. **`ingestOne` is unchanged** up to the end of step 6 (chunks replaced). The one addition: when the document's content changed, the pipeline enqueues `rag.graph_extract` for it.
   - "Changed" means the existing content-hash short-circuit, plus any change in engine version.
   - Graph failures never fail ingestion.
2. **`rag.graph_extract` (per document).**
   - Loads the stored, already redacted markdown (`documents.markdown`) and the metadata.
   - For code, sends that redacted text to `rag-parser`'s `/code-structure` endpoint (§12). The graph never sees structure derived from raw bytes.
   - Code sources go through the full compliance stack unchanged (my call). A token the identifier pack redacts inside code stays redacted in the graph. A file the content screen or label gate quarantines is absent from the graph, as it is from search.
   - Runs the builders that apply.
   - In one transaction, replaces that document's evidence and descriptions, and upserts nodes and edges.
   - Updates `graph_build_state`.
   - Skips quarantined and inactive documents.
3. **`rag.graph_link` (after a source sync, de-duplicated across the whole corpus).**
   - Waits until the source has no pending rows in `graph_build_state`, so it never links a half-extracted source.
   - Resolves cross-source references, for example a dependency on `package:npm:X` to the repo that publishes `X`, or an HTTP call to the service that exposes the route.
   - Removes orphans.
   - Is idempotent.
4. **`rag.graph_summarize` (per source and ACL group).**
   - Runs only for sources that opt in.
   - Splits the source's documents into **ACL groups**: documents with identical per-document access lists (D-39). In a source without per-document ACLs, the whole source is one group.
   - Runs community detection over each group's subgraph and writes summaries through `GraphLlm` within the budget. A caller's whole-corpus answer draws on the summaries of every group they can see. Summaries stop at source boundaries: a knowledge base made of three SharePoint sites gets no community that spans all three in this phase.
   - Records the contributing documents.
   - Re-runs when any contributing document changes, is quarantined or is deleted, and when an access list changes.
   - Skips groups below a minimum size (my call, tunable). SharePoint items with unique permissions would otherwise produce many tiny summaries.
5. **Backfill.** A one-off command enqueues `rag.graph_extract` for every existing document of the chosen sources.
6. **Off switch and rollback.** A global switch and a per-source switch stop graph jobs and hide graph tools. Graph tables hold only derived data, so rolling back means truncating them; turning back on means running the backfill.

## 10. Visibility rules

These are enforced in SQL, in the same statement as the query. Visibility reuses generic-rag's existing pieces:

- `effectiveSourceFilter` / `enforcedSourceIds`;
- `lifecycle_status = 'active'`;
- `servableDocumentPredicate(resolveNeverAllowLabelIds(...))`;
- `aclPredicate(aclPrincipals)` (per-document ACLs, D-39).

A document passing all four is a **servable document** for the caller.

| Item         | Visible to the caller when                                                                                                                                     |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Evidence row | Its document is servable                                                                                                                                       |
| Node         | It has at least one visible evidence row                                                                                                                       |
| Edge         | It has at least one visible evidence row **and** both of its endpoint nodes are visible                                                                        |
| Description  | Its document is servable (only those descriptions are returned)                                                                                                |
| Summary      | **Every** document it was written from is servable, and its source is in the caller's scope (because summaries are per ACL group, this holds for whole groups) |

**Consequences**

- **No extra policy code.** A label tightening, a quarantine, a revoked source grant or a purge is reflected in the very next query. Changes to per-document access lists work the same way.
- **Generic-rag's guarantee applies to the graph.** A forbidden item is indistinguishable from a missing one, so an agent cannot use "not found" to probe for things it can't see.
- **Admin and fail-closed scopes behave as in search.** `null` scope means admin; `[]` returns nothing.
- **Graph text sent to a model is screened.** If a graph tool's result text is ever sent to a model, for example the `graph_answer` tool, it goes through `screenForGeneration` first, the same as retrieved chunks.
- **Graph tool calls are audited.** They write to the audit log the same way `search_documents` does, under the same `AUDIT_LOG_CONTENT` policy for question text.
- **Repo permissions need nothing extra.** Code documents carry their repo's mirrored access list (§6, item 4), so `aclPredicate` covers them. Because every document in a repo shares one list, a repo is one ACL group, and code summaries are effectively per repo. A cross-repo edge, such as "repo B depends on package P", stays hidden from a caller who can't read B, so `package_dependents` never reveals a repo the caller can't open.

## 11. Agent tools

These are new tools on generic-rag's existing MCP server. Each one has a matching `@rag/services` function and an API route. Every result includes:

- citations (repo, path and line range, or document id and section);
- the source's last-synced time;
- for code, the commit SHA;
- edge confidence where it applies.

| Tool                                          | Answers                                                                                                                                            |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `find_symbol`                                 | Where X is defined, optionally limited to one repo                                                                                                 |
| `symbol_references`                           | What calls or uses X, within the repo                                                                                                              |
| `package_dependents` / `package_dependencies` | Which repos depend on package X, and what repo Y depends on                                                                                        |
| `service_consumers` / `service_dependencies`  | Who calls this route or consumes this queue, and what this service calls                                                                           |
| `graph_neighbors`                             | A generic one-to-three-hop neighborhood of any node, filtered by edge kinds                                                                        |
| `cfr_references`                              | What a section cites and what cites it, and where a term is defined                                                                                |
| `graph_answer`                                | A local or global question answered from graph context plus hybrid retrieval, with citations. For eCFR and SharePoint, and for the §13 comparison. It runs through `askQuestion`'s generation path (below). |

**Tool behavior**

- **The repo-scoped default fits how agents work.** Agents usually work inside one repo, so tools accept an optional `repo` (source) argument and default to the caller's whole scope.
- **Every graph read accepts the caller's source pick** (`requestedSourceIds`), intersected with the scope through `effectiveSourceFilter`, exactly as the retriever does. That is how a tool's `repo` argument and a user's knowledge-base pick in the web app reach the graph.
- **Citations are capped** per node and per edge (20 returned, plus the total count), so a symbol referenced thousands of times doesn't flood a result.

**Graph context in `ask` (behind the switch).** When the switch is on for a knowledge base, `askQuestion` adds graph context to the passages it already retrieves: for each question it finds the graph nodes the retrieved passages cite, expands their neighborhood within the caller's scope, and adds the cited evidence passages. Everything after retrieval is unchanged and still applies: `screenForGeneration`, the refusal floor, citation checks, consumer and source prompts, and the audit row. `graph_answer` is the same path called from MCP. There is no second generator.
- **Results are capped.** Each tool has a maximum node count and a hop limit, and a truncated result says that it was truncated.

## 12. Parser split

**What moves.** `generic-rag/services/parser-py` becomes a standalone repo and service, `rag-parser`, released as a versioned container image.

**What stays.**

- `GET /health` and `POST /parse` keep their current contract, so the existing `ParsedDocument` consumers don't change.
- generic-rag keeps its `Parser` interface and `packages/rag/src/parser/parser-client.ts`.

**What's added.**

- **A new `POST /code-structure` endpoint.** It takes text (the already redacted code) plus a language or filename and returns a `codeStructure` block built with **py-tree-sitter**:
  - the language;
  - definitions (kind, qualified name, line range);
  - references and calls (name, line);
  - imports;
  - string literals that look like routes, queue names, table names or URLs (for the service-call builder).

  It works on text, not raw bytes, so it can run after redaction.

- **Chunk boundaries on `/parse`.** For code files, `/parse` also returns suggested chunk boundaries at function and class level, as line ranges only, with no names or strings. The field is additive and optional.

- **Code-aware chunking.** generic-rag's chunker uses the suggested boundaries for code documents, so vector search over code improves too.

**Integration.**

- **Types.** The OpenAPI spec is published with each release. Both repos generate their TypeScript types from it: generic-rag through `pnpm gen:parser-types`, and the engine's types the same way.
- **Deployment.** generic-rag's compose files, Dockerfiles and Terraform point at the published image tag instead of the in-repo build.
- **History.** The move keeps git history if practical; that is left to the builder.

## 13. Evaluation

The evaluation does two jobs: it is the evidence gate for ever feeding graph results into `ask`, and it is the platform's §9.7 experiment.

- **Where the questions come from (owner).** Real questions from generic-rag's audit log, from a deployment that runs with `AUDIT_LOG_CONTENT=full`, drawn from the owner's team. The extraction:
  - reads `question_text` for one team's callers, through the identifier redaction pack, inside the boundary;
  - drops refused questions and duplicates;
  - has each question labelled by the team that owns the code it is about (owner). That labelling is the gate's human input. The owning team is taken from the repo's `CODEOWNERS` or its admins on the git host. SharePoint questions are labelled by the team that owns the site (its site owners), and eCFR questions by the team that owns that source in generic-rag;
  - keeps the gold set inside the boundary, loaded through `GOLD_SET_PATH`. It is never committed to a repo.

  The audit log covers `ask` and `search` calls only, so it gives SharePoint, eCFR and `search_documents` questions. Code-graph questions are added once agents use the graph tools, from those tools' own audit rows (§10). Until then, the code group uses questions written for the purpose, and the results say so.

- **Harness.** Reuse generic-rag's existing harness (`docs/evaluation/`, `pnpm eval:gold`). Add a graph question set with three groups:
  - code questions with exact expected answers (sets of repos, files and symbols), scored on exact precision and recall;
  - eCFR multi-hop questions;
  - SharePoint local and global questions.
- **Per knowledge base.** Each knowledge base has its own gold set, and every answer is checked for citations from outside its knowledge base. Any such citation is a failure.
- **Comparison.** Each question runs two ways: hybrid search plus reranking (`ask` with the switch off), and with graph context (`ask` with the switch on). For each, record:
  - answer quality, with the LLM-judge biases noted in the research;
  - citation correctness;
  - tokens per query;
  - latency;
  - build cost per source.
- **Leak test.** A test where a caller without access to source B must get no node, edge, description, summary or node key that only B supports. It also covers quarantine, label tightening, repo permissions (private, internal, deny entries, a revoked grant), static-token and admin-static-token callers on code tools, and route keys. This test is a release blocker.
- **Volume test.** In step 2, load a synthetic graph at the expected size (every call site across ~200 repos, on the order of tens of millions of evidence rows) and measure each tool's traversals with the permission filters applied.

## 14. Build order

1. **In parallel:**
   - **`/code-structure` in the existing in-repo parser,** plus code-aware chunking. The repo split follows later and doesn't block anything, because it needs a new repo, a new in-boundary image build and new approvals.
   - **Engine core and the generic-rag adapter skeleton.** Covers the model, `GraphStore`, schema and migrations, the visibility SQL, the leak test and the volume test first. The engine is consumed as a vendored tarball until the air-gapped registry question is settled.
   - **The per-source access list (D-39 extension) and MCP sign-in** (protected-resource metadata, 401 hint, scope checks), each with its tests.
2. **eCFR end-to-end slice,** right after the engine core: the eCFR builder, the extract job, `cfr_references`, graph context in `ask` behind the switch, `graph_answer`, and a first evaluation on real eCFR questions. eCFR is deterministic, its connector exists, and its documents aren't restricted per document, so this proves or disproves the answer-quality gain before the code path is built.
3. **Parser split** into `rag-parser`, once its image build is in place.
4. **Code path end to end.** Covers the git connector with repo permission mirroring and reference resolution for GitHub and Azure DevOps (and its fidelity tests), the code and manifest builders, `graph_link` for package dependencies, and the code MCP tools. The code tools are not enabled until mirroring passes its fidelity tests.
5. **Service-call links,** using deploy manifests for exact matches.
6. **Connector-metadata builders.**
7. **Prose builder and per-source summaries** for SharePoint, behind the opt-in and budget.
8. **The evaluation run** (§13). Revisit the `ask` decision with its results.

Each step ships on its own and leaves generic-rag's existing behavior unchanged.

## 15. Decision log

| Decision                                                                                                                                                                                                        | Whose                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Build now, even though the platform deferred it                                                                                                                                                                 | Owner                                                                  |
| Serve both question types: multi-hop and whole-corpus                                                                                                                                                           | Owner                                                                  |
| Coding agents across many repos, usually working in one repo                                                                                                                                                    | Owner                                                                  |
| Approach C (engine in graphrag, hosted by generic-rag)                                                                                                                                                          | Owner                                                                  |
| Cross-repo links: package dependencies and service calls first, symbol-level links later                                                                                                                        | Owner (accepted my pick)                                               |
| Use tree-sitter                                                                                                                                                                                                 | Owner                                                                  |
| Split the parser out into a reusable service                                                                                                                                                                    | Owner                                                                  |
| Graph results reach agents through MCP and users through `ask`, behind a per-knowledge-base switch that is off by default (replaces agent-only first) | Owner |
| C1: engine as a library with a storage interface (over C2, a separate service)                                                                                                                                  | My call, accepted                                                      |
| Plain Postgres tables, not AGE or Neo4j                                                                                                                                                                         | My call                                                                |
| Follow-on worker jobs, not inline graph building                                                                                                                                                                | My call                                                                |
| Visibility computed at query time from evidence documents; summaries need every contributing document visible; summaries kept per source and ACL group                                                          | My call                                                                |
| Engine written in TypeScript; tree-sitter runs in Python inside `rag-parser`                                                                                                                                    | My call (follows from the parser split)                                |
| General git connector, one repo per source                                                                                                                                                                      | My call                                                                |
| Initial language set (TS/JS, Python, Java, C#, Go)                                                                                                                                                              | My call                                                                |
| Exact-key entity matching only in this phase                                                                                                                                                                    | My call                                                                |
| Prose extraction is off by default, with per-source and per-document token caps                                                                                                                                 | My call                                                                |
| Tree-sitter output stored in the graph only from redacted text (new `/code-structure` endpoint); code goes through the full compliance stack                                                                    | My call                                                                |
| Target generic-rag `origin/main`; the graph takes the same scope object as the retriever                                                                                                                        | My call                                                                |
| Under ~200 repos, GitHub (Enterprise Cloud) and Azure DevOps, default branch only; store every call site and reference                                                                                          | Owner                                                                  |
| Repo visibility mirrors git host read permissions, through D-39 per-document access lists                                                                                                                       | Owner                                                                  |
| How permissions are mirrored: users and Entra groups stored, host-local groups expanded, unmapped users dropped, fail closed, refreshed by `rag.refresh_acls`                                                   | My call                                                                |
| Evaluation questions from the audit log of a deployment running `AUDIT_LOG_CONTENT=full`, labelled by that team                                                                                                 | Owner                                                                  |
| Deploy manifests in the repos are the source of truth for service ownership                                                                                                                                     | Owner                                                                  |
| Extend D-39 with one access list per source (repo)                                                                                                                                                              | Owner                                                                  |
| GitHub mirroring by visibility (private, internal, public); Azure DevOps deny entries expanded or fail closed                                                                                                   | My call                                                                |
| Agents sign in as their user with Entra; MCP publishes protected-resource metadata; no OBO exchange; headless agents use workload identity; static tokens reach no mirrored code, including admin static tokens | Owner asked for user sign-in plus static tokens; the design is my call |
| Evaluation questions from the owner's team; each question labelled by the team that owns the content it is about; gold set stays in the boundary                                                                             | Owner                                                                  |
| Route keys use host, not service name; evidence foreign keys are `RESTRICT`; per-repo reference resolution with confidence                                                                                      | My call                                                                |
| `/code-structure` built in the in-repo parser first; the repo split no longer blocks the build                                                                                                                  | My call                                                                |
| Knowledge bases use the existing concept now; a first-class knowledge base is planned as separate work | Owner |
| Graph reads take the caller's source pick; citations capped at 20 per item; graph context in `ask` goes through `askQuestion`'s existing generation path; eCFR end-to-end slice right after the engine core; per-knowledge-base evaluation | My call |
| A new decision record supersedes D-36 | My call |

## 16. Left to the builder

- Exact table and column names, indexes, and the migration split.
- The pg-boss queue settings: retries, concurrency, expiry.
- The community detection algorithm and library (Louvain or Leiden), and the summary prompt wording.
- The npm registry for `@graphrag/engine` once the vendored tarball is replaced.
- Whether Entra's OAuth 2.1 profile is available on Azure Government's sign-in endpoint, and that each agent client in use accepts a pre-registered client ID.
- Which Entra group represents "all enterprise members" for GitHub internal repos.
- The minimum ACL-group size for summaries.
- Whether the parser repo split keeps git history.
- Tool names and argument shapes within the intent of §11.
- Tree-sitter query files for each language, and the grammar versions.
- Which GitHub identity mode the org uses (Enterprise Managed Users or SAML SSO), and so which of the two user-mapping paths gets built first.
- The GitHub App or service-principal permissions the connector needs on each host (read contents, read metadata and members), within the boundary's identity rules.
- Which manifest formats the service-call builder parses first, from what the indexed repos actually contain.
