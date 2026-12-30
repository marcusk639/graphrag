# Plan 8: Service-call links from deploy manifests — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Link "service X calls service Y" across the indexed repos, but only on an **exact match**. A match has two sides:

- **In X's code:** a URL's host, or a queue name used in a queue context.
- **In a deploy manifest:** a name the manifest declares.

Every edge needs its own readable evidence, and both of its endpoints must be visible. A user who can read repo X but not repo Y must learn nothing about Y through these links: not that it exists, not its service names, not its hosts.

**Architecture:** The engine (`~/dev/graphrag`) moves to the next free minor version (0.6.0 in this plan's text) and gains five things:

- **Deploy-manifest parsers.** They are line-aware, have no runtime dependencies, and read only literal names and values. The formats are the four the owner named:
  - Terraform `azurerm`;
  - Bicep and ARM JSON;
  - Kubernetes YAML and Helm (literal `values.yaml` and template-free chart files, never rendered);
  - Docker Compose.
- **A deploy builder** (`deploy`). For each manifest file it writes:
  - `service` nodes, keyed per repo;
  - `host` and `queue` nodes;
  - `defines` and `owns` edges, all with home evidence at the declaring line and `confidence: exact`;
  - `DeployLinkFacts`, a new link-fact kind, `deploy`.
- **A queue-call table.** The known queue and messaging client calls in Plan 5's five languages, plus a rule for which config keys name a queue.
- **Cross-source linker reads.** A `SourceLinker` may name `externalKinds`. The host then also passes that kind's facts from every other built source to `buildIndex`, flagged `external`.
- **Two linkers.**
  - `service-link` writes `calls_host`, `calls_service` and `uses_queue` edges from code files and symbols.
  - `service-config-link` writes the same kinds from a service to what its own manifest settings point at.

  Both match exact keys only. There is no pattern fallback.

generic-rag makes the following changes:

- **The parser.** `/parse` returns deploy manifests byte for byte through Plan 7's text-config route, gated by `pnpm eval`:
  - by file name for Compose, Terraform, Bicep and Helm values;
  - by a content check for Kubernetes YAML and ARM JSON, which have no reserved names.
- **Storage.** One migration:
  - adds `deploy` to `graph_link_facts_kind_check`;
  - adds an index for corpus-wide fact reads;
  - adds two columns to `graph_link_state`: the external digest a run used, and a fingerprint per linker.
- **The link job.** It reads other repos' deploy facts, folds a corpus digest into its fingerprint, and skips a linker whose inputs are unchanged.
- **The sweep.** `rag.graph_orphans` re-links every source whose recorded external digest is behind the corpus.
- **Tools.** `service_consumers` and `service_dependencies`. Each has an MCP tool, an `@rag/services` function and an API route, behind Plan 7's `requireUserScope` and `GRAPH_CODE_TOOLS_ENABLED`.

**Why it can't leak.** The same rule holds for every format:

- Host, queue and service nodes get evidence only from the manifest that declares them.
- A linker writes only edges, and only between nodes that already exist (Plan 7's `replaceLinkEvidence`).

So a call-site edge into a host or queue is visible only to a caller who can read some manifest declaring it. A caller who reads X but not Y gets exactly what they would get if Y did not exist. That falls out of Plan 1's `visibleEdgeCondition`; there is no new permission SQL.

Every read still goes through `@rag/db` `graph-visibility.ts`.

**Not in this plan:**

- **Routes.** No `route:` nodes, and no `calls_route` or `exposes` edges. An exact route needs an OpenAPI spec and an HTTP method, and Plan 5's `route` literals carry neither. `service_consumers` answers hosts, queues and services, not routes.
- **Fallbacks and tracing.** No `pattern` fallback (§8), no fuzzy or LLM matching, no runtime tracing. A literal that matches no declaration produces nothing.
- **Rendering Helm charts**, Kustomize overlays, Container Apps YAML, pipeline YAML and `*.tfvars` ("Settled here", item 2).
- **Values that aren't literals.** Terraform variables, modules and `for_each` keys; Bicep and ARM expressions; Helm templates. These are skipped and counted, never guessed.
- **Code-side config indirection.** `process.env.X`, `os.environ[...]` and app settings files are not literals. Manifest-side settings are covered: Compose `environment`, container app `env`, Kubernetes container `env`.
- **Other links and hosts.** Tables (`reads` and `writes`), App Service, custom domains, and the external FQDNs of container apps.
- **Changes to Plan 7's code tools.** `symbol_callees` and `code_impact` follow `calls` and `references` only, so the new edge kinds never enter them.

**Tech Stack:** TypeScript 5.9.3, Node ≥22.12, pnpm 9.12.0, Vitest 4.1.12, Drizzle ORM 0.45 with hand-written SQL migrations, Postgres 16 (`pgvector/pgvector:pg16` locally), pg-boss 12.41, Python 3 and FastAPI in `services/parser-py`, tree-sitter (Plan 5).

**Spec:** `docs/superpowers/specs/2026-12-28-graphrag-design.md`:

- §4: builders read redacted text only.
- §7: keys, the route-key note and orphans.
- §8: the service-call row and service-call matching.
- §9.3: `rag.graph_link` resolves cross-source references.
- §10: an edge needs visible evidence and both endpoints.
- §11: `service_consumers` and `service_dependencies`.
- §12: literals.
- §13: the leak test.
- §14 step 5.
- §15: "Deploy manifests in the repos are the source of truth for service ownership" (owner).
- §16: manifest formats.

Upstream plans:

- Plan 5: `CodeLiteral`, plus the upstream addition U1 below.
- Plan 6: one repo is one source; `GitDocumentFacts`.
- Plan 7 (revised, 25 tasks): all of it, especially "Interfaces Plan 8 builds on". This plan applies the six "Cross-source" changes listed there; "Reconciliation with Plan 7" below maps each one to a task.

Plan index: `docs/superpowers/plans/2026-12-28-graphrag-plan-index.md`.

## Upstream addition this plan depends on (U1: literal context)

Queue names match only in a queue context ("Settled here", item 4). Plan 5's original `CodeLiteral { value, shape, line }` doesn't say where a literal sits, so Plans 5 and 7 add that context: Plan 5's Task 11 (`extractorVersion` 2, `schemaVersion` still 1) and Plan 7's version-2 literal facts (`LiteralTuple` `[value, shape, line, callee, argIndex, key]`, `CODE_EXTRACTOR_VERSION = 2`). The bump re-extracts every code document once. **Plan 8's Task 7 does not start until U1 has landed.** The summary below restates what Plans 5 and 7 define; where wording differs, Plan 5's contract wins.

- **Plan 5** (`services/parser-py/app/code/extract.py`, `app/models.py`, the per-language queries, `openapi.json`) adds three fields to `CodeLiteral`:
  - `callee: str | None`. Set when the literal is a direct positional argument of a call or constructor. It is the callee's text with whitespace removed, at most 256 characters, for example `client.createSender`, `ServiceBusClient.get_queue_sender` or `amqp.Channel.QueueDeclare`. For a constructor (`new QueueClient(…)` in TS, JS, C# and Java; a bare class call in Python), it is the type name as written. Otherwise null.
  - `arg_index: int | None`. The literal's 0-based positional index in that call. Null for a keyword or named argument, which sets `key` instead.
  - `key: str | None`. The name the literal is bound to, at most 128 characters. One of: an object or dict property key; a keyword or named argument (Python `queue_name=`, C# `queueName:`); a Go struct field (`Topic:`); or the left side of a variable, constant or field declaration or a simple assignment. Otherwise null.

  Tests to add in Plan 5, one per language for each of `callee`, `arg_index` and `key`:
  - `test_literal_context_records_the_callee_and_argument_index`
  - `test_literal_context_records_the_bound_key`

  `extractorVersion` goes from 1 to 2, and `schemaVersion` stays 1. On the wire and in `@rag/core` the fields are `callee`, `argIndex` and `key` (Python `arg_index`). Rollout order: parser first.

- **Plan 7** (`src/link.ts`, `src/code/builder.ts`) carries the context in the stored facts:
  - `LiteralTuple` becomes `[value, shape, line, callee: string | null, argIndex: number | null, key: string | null]`;
  - `CodeLinkFacts.version` goes to 2;
  - `CODE_EXTRACTOR_VERSION` follows the parser.

  The bump rebuilds every code document once.

- **If U1 has not landed** when Plan 8 executes, run Tasks 1–6 and 8–17 anyway. In that case `service-link` writes no `uses_queue` edges from code: Task 7's code-queue branch reads only version-2 facts, and its test `version-1 code facts never link a queue` covers it. Queue links from manifest settings still work. Tell the owner.

## Global Constraints

- **Dependency order.** Plan 8 starts after Plan 7.
  - **Part A** (engine) branches from Plan 7's engine branch once Plan 7's Part A is packed. U1 gates Task 7 only.
  - **Parts B and C** need Plan 7's generic-rag branch, merged or not. Plan 7 in turn needs Plans 2–6.
- **Engine branch.** In `~/dev/graphrag`, branch `feat/engine-service` from the engine branch that holds the highest packed version at execution time. By the index's build order that is Plan 7's `feat/engine-code` at 0.5.0:

  ```bash
  git -C ~/dev/graphrag switch -c feat/engine-service feat/engine-code
  ```

  The engine has no remote. Every Part A path is relative to `~/dev/graphrag`.

- **generic-rag worktree.** Branch `feat/graph-service-calls` in a new worktree, `~/dev/generic-rag-graph-service-calls`. Never touch the `~/dev/generic-rag` checkout; another session holds it.
  - **While Plan 7 is unmerged**, base the branch on Plan 7's branch `feat/graph-code`. Use the local branch, which every worktree of the repo shares (Plan 7 works in `~/dev/generic-rag-graph-code`), or `origin/feat/graph-code` if it was pushed:

    ```bash
    git -C ~/dev/generic-rag-graph fetch origin
    git -C ~/dev/generic-rag-graph worktree add ../generic-rag-graph-service-calls -b feat/graph-service-calls feat/graph-code
    git -C ~/dev/generic-rag-graph-service-calls rev-parse HEAD   # record this base SHA in your task notes
    ```

  - **Once Plan 7 has merged**, base it on `origin/main`:

    ```bash
    git -C ~/dev/generic-rag-graph fetch origin
    git -C ~/dev/generic-rag-graph worktree add ../generic-rag-graph-service-calls -b feat/graph-service-calls origin/main
    ```

  - **If Plan 7 merges while this branch is in flight**, run `git fetch origin && git rebase --onto origin/main <recorded base SHA>`, which works whether Plan 7 was squashed or not. Then apply the rebase rule.

  Every Part B and Part C path is relative to `~/dev/generic-rag-graph-service-calls`. On a fresh worktree, run `pnpm install && pnpm -r build` before any test.

- **Rebase rule.** After any rebase:
  1. renumber this plan's migration: the file name, the journal entry and its `migration-guard.test.ts` case, together;
  2. re-check the D-number and the engine version against what has landed.

  Whichever of two branches with a migration merges second renumbers.

- **Read first.** The root `AGENTS.md`, `docs/agents/*.md`, and the `AGENTS.md` of each package a task touches: `packages/db`, `packages/graph`, `packages/services`, `apps/worker`, `apps/mcp`, `apps/api` and `services/parser-py`.
- **Database access only through `@rag/db`.** `@rag/db` must not import `@graphrag/engine`.
  - All permission SQL is composed from `graph-visibility.ts` (`servableDocumentFilter`, `visibleEvidenceFrom`, `visibleNodeExists`, `visibleEdgeCondition`). A new read must not restate a filter.
  - The link job's reads, including the cross-source reads this plan adds, are system reads, like extract's. They never serve a caller.
  - `graph_link_state` (fingerprints, digests and `stats`) depends on repos a given user may not read. No tool, route or service result may ever return it.
- **Migrations.** One forward-only, hand-written migration, `packages/db/drizzle/00NN_graph_service_calls.sql`.
  - `packages/db/src/migration-guard.test.ts` requires contiguous numbering (tag = idx + 1). Take the next number after the base's journal tail. By the index's build order Plan 7 takes `0039_graph_code`, so this one is expected to be idx 39, `0040_graph_service_calls`. Verify at execution time.
  - `when` must be strictly greater than the tail's. By build order Plan 7 takes 1816000000000; use 1817000000000 unless it is taken.
  - Whichever branch merges second renumbers.
  - The migration uses no enum. `graph_link_facts.kind` is `text` with a `CHECK` constraint, so no new enum value is used in the batch that adds it.
- **Decision record.** Take the next free `D-<nn>` in `docs/architecture/DECISIONS.md` at execution time. By the index's build order Plan 7 expects D-53, so expect D-54.
- **Engine changes are breaking for `@rag/graph`.** Bump the engine to the next free minor at execution time. By the index's build order Plans 2, 9, 10 and 7 take 0.2.0 to 0.5.0 first, so this plan expects 0.6.0 and writes it throughout; substitute the version taken. In the same change:
  - re-run `pnpm pack:vendor`;
  - replace `packages/graph/vendor/graphrag-engine-*.tgz` and the `@graphrag/engine` dependency path;
  - run `pnpm install`, which updates `pnpm-lock.yaml`;
  - record the tarball's sha256 in `packages/graph/AGENTS.md`.
- **Test database.** Create it once with `psql postgres://rag:rag@localhost:5432/postgres -c 'CREATE DATABASE rag_graph_plan08'`.
  - Run with `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan08`. Live tests create and drop their own child databases from it, as `graph-test-db.ts` does.
  - Never use the shared `rag` database.
  - Tests never call a network service. The parser is faked except in `services/parser-py`'s own tests.
- **800-line hard cap per file** (pre-commit hook). New logic goes in new files:
  - one engine file per format under `src/deploy/`;
  - `apps/worker/src/handlers/graph-link-external.ts`;
  - `packages/db/src/graph-link-external.ts`;
  - `packages/db/src/graph-source-edges.ts`;
  - `packages/services/src/service-calls.ts`.

  Keep the handlers Plan 7 created under 400 lines each.

- **Tests.** Colocated; DB tests are `*.live.test.ts`, skipped without `TEST_DATABASE_URL`.
- **Permission tests.** Every "can see" assertion is paired with an identity that sees nothing. A forbidden item looks exactly like a missing one: reads return `null` or empty, never an error.
- **Logs.** Log ids, counts and error names only. Never log document content, node keys, host, queue or service names, or paths. Use pino, never `console.*`.
- **Configs.** Don't create or edit lint or formatter configs; a hook blocks them. Don't edit `.env`.
- **Builders read redacted text only** (spec §4). The deploy builder reads `input.markdown`, never stored raw bytes.
- **No URL or secret value is stored.**
  - From a manifest URL setting, the deploy facts keep only the setting's name and the URL's host.
  - From a setting whose name names a queue, they keep the name and the value, and only if the value is a valid queue name (`DEPLOY_NAME_RE`).
  - From a code literal, the linker writes only an edge and `detail: { via }`.

  Credentials, paths and query strings never reach the graph.

- **The off state is unchanged.**
  - When `GRAPH_ENABLED=false`: nothing in this plan runs or registers.
  - When `GRAPH_CODE_TOOLS_ENABLED=false` (the default): the two service tools and their routes are not registered.
  - When a git source's build switch is off: its deploy facts are read by no other source's link run.
  - **The one approved exception is Task 9.** Deploy manifests now come back from `/parse` byte for byte, for every connector. It ships only if `pnpm eval` shows ordinary answers are no worse.
- **Retrieval-affecting changes.** Task 9 needs `pnpm eval` before and after, both recorded in its commit body (root `AGENTS.md`).
- **Commits.** Conventional format: scoped in generic-rag (`feat(db):`, `test(services):`, …), unscoped in the engine, as in Plan 7. Stage files by name. No attribution lines in commit messages.

## Settled here (spec §16 and owner answers)

1. **Formats** (owner, 2026-12-30: "the org's repos use all four"). The parsers cover:
   - Terraform `azurerm`;
   - Bicep and ARM JSON;
   - Kubernetes and Helm;
   - Docker Compose.

   The owner confirmed that the org's repos use all four. Typical matches, as the fixtures in this plan use them (made-up names):
   - a Compose service `orders-api`, called from the same repo as `http://orders-api:8080/v1` → `calls_service`;
   - a Terraform container app `inventory-api` with ingress, called from another repo as `https://inventory-api/stock` → `calls_host`;
   - a Bicep Service Bus queue `order-events`, passed to `client.createSender("order-events")` → `uses_queue`.

2. **Helm is read, never rendered** (my call). The worker has no `helm` binary and no network, and rendering would also need release names and per-environment values that the repo doesn't hold. Plan 8 reads two things from a chart:
   - **Plain manifests.** A YAML document with no `{{` is a Kubernetes manifest and goes through the Kubernetes parser, whether it sits under `templates/` or anywhere else. A document containing `{{` is skipped and counted.
   - **Literal values files** (`values.yaml`, `values.yml`, `values-*.yaml`, `values.*.yaml`), and from them only the `helm create` scaffold keys whose meaning is fixed:
     - `ingress.hosts[].host` and `ingress.tls[].hosts[]` are global hosts;
     - `fullnameOverride` names the service that owns them;
     - without it, the repo owns them.

     Chart-specific keys are not guessed.
3. **Which names are repo-local and which are global.** A name that only resolves inside one deployment's network is **repo-local**. It matches only code and settings in the same repo, and it points at the `service:` node, never at a shared `host:` node. Otherwise every repo with a Compose service named `cache` would claim every other repo's `redis://cache:6379` call.

   | Format      | Repo-local names                                             | Global hosts (`host:<name>`, owned by a service, or by the repo when no service is named)                                                                                                                                        | Queues (`queue:<name>`, owned by the repo)                                                                                                       |
   | ----------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
   | Compose     | service key, `hostname`, `container_name`, network `aliases` | —                                                                                                                                                                                                                                | —                                                                                                                                                |
   | Terraform   | —                                                            | `azurerm_container_app` literal `name` with an `ingress` block                                                                                                                                                                   | `azurerm_servicebus_queue`, `azurerm_servicebus_topic`, `azurerm_storage_queue` literal `name`                                                   |
   | Bicep / ARM | —                                                            | `Microsoft.App/containerApps` literal `name` with `properties.configuration.ingress`                                                                                                                                             | `Microsoft.ServiceBus/namespaces/queues` and `/topics`, `Microsoft.Storage/storageAccounts/queueServices/queues` literal name (last `/` segment) |
   | Kubernetes  | `Service` `metadata.name`                                    | with a literal `metadata.namespace` `ns`: `<name>.<ns>`, `<name>.<ns>.svc`, `<name>.<ns>.svc.cluster.local`; `Ingress` `spec.rules[].host` and `spec.tls[].hosts[]` (no wildcards), owned by each literal `backend.service.name` | —                                                                                                                                                |
   | Helm values | —                                                            | `ingress.hosts[].host`, `ingress.tls[].hosts[]`, owned by `fullnameOverride`                                                                                                                                                     | —                                                                                                                                                |

   Services are declared by:
   - Compose service keys;
   - container apps (Terraform, Bicep, ARM);
   - Kubernetes `Service`, `Deployment`, `StatefulSet`, `DaemonSet`, `Job` and `CronJob` names (one name is one node);
   - Ingress backend names;
   - Helm `fullnameOverride`.

   Settings are read from:
   - Compose `environment`;
   - container app `env`, with literal `name` and `value`;
   - Kubernetes `containers[].env[]`, with literal `name` and `value`, in the workload kinds above.

4. **Matching rules.** All matches are exact. Anything else produces nothing.
   - **URL literal** (Plan 5 shape `url`). Take the host with `urlHost`:
     1. the scheme is `^[A-Za-z][A-Za-z0-9+.-]*://`;
     2. userinfo before the last `@` is dropped;
     3. a numeric `:port` is dropped;
     4. a bracketed IPv6 address, a second `:`, `$`, `{`, `%` or any character outside `[a-z0-9._-]` after lower-casing means no host;
     5. a trailing `.` is removed;
     6. a dotted-quad IPv4 address or `localhost` means no host.

     Then:
     - a repo-local name from the code's own repo, held by exactly one service → `calls_service`;
     - otherwise a declared global host → `calls_host`;
     - otherwise nothing.

     The whole host must equal the declared name.

   - **Queue literal** (Plan 5 shape `name`, at least 3 characters, needs U1). The value, case-sensitive, must equal a declared queue or topic name, **and** the literal must sit in a queue context. That means either:
     - (a) its `callee` and `argIndex` match a row of `QUEUE_CALLS` for the file's language; or
     - (b) its `key` names a queue under `isQueueKey`.

     Then → `uses_queue`. A bare string equal to a queue name never links.

   - **`QUEUE_CALLS`** (engine, `src/deploy/queue-calls.ts`). Each row is `{ languages, callee, arg }`. A row matches when the literal's callee equals the row's `callee` or ends with `.` + it (`::` and `->` count as `.`). Rows:

     | Client               | TS / JS                                       | Python                                                                                            | C#                                                                                    | Java                                           | Go                                                                     |
     | -------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------- |
     | Azure Service Bus    | `createSender` 0, `createReceiver` 0          | `get_queue_sender` 0, `get_queue_receiver` 0, `get_topic_sender` 0, `get_subscription_receiver` 0 | `CreateSender` 0, `CreateReceiver` 0, `CreateProcessor` 0, `CreateSessionProcessor` 0 | `queueName` 0, `topicName` 0 (client builders) | `NewSender` 0, `NewReceiverForQueue` 0, `NewReceiverForSubscription` 0 |
     | Azure Storage Queues | `getQueueClient` 0, `QueueClient` 1           | `get_queue_client` 0, `QueueClient.from_connection_string` 1, `QueueClient` 1                     | `GetQueueClient` 0, `QueueClient` 1                                                   | `getQueueClient` 0                             | `NewQueueClient` 0                                                     |
     | RabbitMQ             | `assertQueue` 0, `sendToQueue` 0, `consume` 0 | `queue_declare` 0, `basic_consume` 0                                                              | `QueueDeclare` 0, `BasicConsume` 0                                                    | `queueDeclare` 0, `basicConsume` 0             | `QueueDeclare` 0, `Consume` 0                                          |
     | Kafka                | — (kafkajs passes `{ topic }`: the key rule)  | `KafkaConsumer` 0                                                                                 | `Subscribe` 0, `ProduceAsync` 0                                                       | `ProducerRecord` 0, `subscribe` 0              | — (`kafka.Writer{Topic:}`: the key rule)                               |
     | BullMQ               | `Queue` 0, `Worker` 0                         | —                                                                                                 | —                                                                                     | —                                              | —                                                                      |

     Generic names such as `send` and `publish` are deliberately absent. Adding a row raises `SERVICE_LINKER_VERSION`.

   - **`isQueueKey(key)`.** Drop `_`, `-` and `.`, lower-case the rest, and accept the key when it equals or ends with `queue`, `queuename`, `topic` or `topicname`. So `ORDERS_QUEUE`, `queue_name`, `queueName`, `topic` and `SERVICEBUS_TOPIC_NAME` qualify; `queues`, `queueUrl` and `name` don't. The same rule picks the manifest settings whose value is a queue name.
   - **Manifest settings.** Two kinds of setting link from the service that declares them; a service never links to itself.
     - A URL value is matched by its `urlHost`, exactly as a URL literal.
     - A setting with `isQueueKey(name)` and a value equal to a declared queue → `uses_queue`.
   - **Where a call-site edge starts.** At the innermost definition (`DefTuple`) whose line range contains the literal's line, as `symbolKey(repo, path, qualifiedName)`; otherwise at the file. On ties, the definition that starts later wins.
   - **Evidence.** One edge-evidence row per literal or setting line, with `confidence: "exact"`. Its `detail` is one of:
     - `{ via: "url" }`;
     - `{ via: "queue-call" }`;
     - `{ via: "queue-key" }`;
     - `{ via: "config", setting }`.

     Nothing from the declaring repo is ever copied into another repo's evidence.
5. **New edge kinds: `calls_host`, `calls_service` and `uses_queue`.** A bare literal carries no HTTP method, so it can't pick a route. A queue call names its client, not whether the code publishes or consumes, so `publishes_to` and `consumes` would be a guess. New kinds also keep Plan 7's code tools (`calls`, `references`) untouched. Edge kinds are free text in the database, so only the engine's `EDGE_KINDS` changes.
6. **Node keys.**
   - Services are per repo: `deployServiceKey(repo, name)` gives `service:<repo slug>:<name>`, so two repos' `api` services never merge. Names match `DEPLOY_NAME_RE` (`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`), so they never contain `:`.
   - Hosts use Plan 1's `hostKey`, lower-cased.
   - Queues use Plan 1's `queueKey`, case kept.
7. **Cross-source reads: `externalKinds`, a corpus digest and a sweep.** Plan 7 keeps these names and types, and runs its own narrower path for cross-repo symbols beside them (`readsPackageExports`, `graph_package_exports`, the declared-exports digest and the exports sweep).
   - **External reads.** A linker that names `externalKinds: ["deploy"]` gets the deploy facts of every other built source, as well as its own.
   - **The corpus digest.** A sha256 over every `(document, kind, content_hash, facts_version)` row of those kinds, from active, unquarantined documents in built sources.
   - **The source fingerprint** hashes four things: `GRAPH_LINK_VERSION`, the source's own digest rows, the external digest, and Plan 7's `exportsDigest`. It replaces Plan 7's `linkFingerprint`.
   - **Per-linker fingerprints.** Each linker hashes its name and version, its own digest rows, the external digest only if it has `externalKinds`, and `exportsDigest` only if it `readsPackageExports`. An unchanged linker skips. So `code-link` re-runs on neither digest, `code-xrepo` re-runs when a declared export table changes, and `service-link` re-runs when another repo's deploy files change.
   - **Two sweeps, in a fixed order.** `rag.graph_orphans` deletes orphans, runs Plan 7's exports sweep, then runs this plan's external sweep. The external sweep enqueues `rag.graph_link` for each built source that has `code` or `deploy` facts and whose recorded external digest differs from the corpus. Both sweeps enqueue through Plan 7's per-source singleton, so a source behind on both gets one link run, and that run reads both digests before paging. Each re-linked source records both digests, so both sweeps converge. There is no new job.
8. **Tools** (within §11). Both take a `UserScope`, read through `graphReadableSources`, and return `CodeCitationView` citations, the cited sources' last-synced times and `truncated`.

   | Tool                   | Arguments                                                                                                                                       | Answers                                                                                                                                  |
   | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
   | `service_consumers`    | exactly one of `host` (1–253), `queue` (1–128, `DEPLOY_NAME_RE`) or `service` (a service key); `repo?` (filters consumers); `limit?` 1–200 (50) | Who calls this host or service, or uses this queue (code files, symbols and services), with the target's visible declarations and owners |
   | `service_dependencies` | `repo` (required, a source id); `service?` (a service key in that repo); `limit?` 1–500 (200)                                                   | What the repo's code and services call, each target with its visible owners                                                              |

9. **Audit endpoints.** `service_consumers` and `service_dependencies`, written through Plan 2's `recordGraphReadAudit` with the canonical query string from Plan 7's `code-graph-view.ts`.
10. **Cost.**
    - The deploy builder changes `GRAPH_BUILD_VERSION`, so every graph document rebuilds once, as with every builder change.
    - `GRAPH_LINK_VERSION` changes, so every source re-links once. U1 adds one rebuild of every code document.
    - After that, a single deploy-file change re-runs `service-link` for every repo with code facts (index plus hash compare; it writes only what changed) and no other linker.

## Deviations from the spec text (flagged for the owner)

1. **No `pattern` fallback.** §8 says: "A call that matches no manifest falls back to naming patterns and gets `confidence: pattern`." This plan is exact-only. Any later pattern fallback must not give a shared `host:` or `queue:` node evidence from a call site. If it did, any reader of the call site could see the node, and the edge would prove that some hidden repo declares it. It would need its own call-site node kind.
2. **A caller who sees only the call site sees nothing.** §7's route-key note expects such a caller to see a `route:` node. Here host and queue nodes get evidence only from declarations. That is stricter, and it is what makes the leak argument hold.
3. **Config indirection.** §8's "through a config value the manifest sets" is covered on the manifest side only. Code reading `process.env.X` is not a literal.
4. **Routes are not linked.** So `service_consumers` answers hosts, queues and services rather than §11's "who calls this route".
5. **New edge kinds** (`calls_host`, `calls_service`, `uses_queue`) instead of §8's "calls route; publishes or consumes queue" ("Settled here", item 5).
6. **The verbatim parser route checks content for Kubernetes YAML and ARM JSON.** Plan 7 matches by file name, but these formats have no reserved names. A `.yaml` or `.yml` file qualifies if it has a column-0 `apiVersion:` and a column-0 `kind:` line. A `.json` file qualifies if a `"$schema"` value in its first 4 KB contains `deploymentTemplate.json#`. Everything else is matched by name, as Plan 7 does.
7. **Helm is not rendered** ("Settled here", item 2). §8 lists Helm; this plan reads only what is literal.

## Reconciliation with Plan 7

Revised Plan 7's "Interfaces Plan 8 builds on" lists six "Cross-source" changes. This plan applies each one:

| Plan 7's item                                                                                                                                                      | Where it lands here                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. `sourceFingerprint` takes `exportsDigest` as a fourth argument and replaces `linkFingerprint`; `linkerFingerprint` hashes it for a `readsPackageExports` linker | Task 14: both signatures, and Plan 7's `linkFingerprint` is deleted. Tests `code-xrepo re-runs when a declared export table changes and service-link does not` and `service-link re-runs when another repo's deploy facts change and code-xrepo does not`. |
| 2. The rebuild reset: Plan 7's `replaceDocumentGraphRows` already sets `fingerprint = 'reset'` (Plan 7 Task 13); Plan 8 adds only the per-linker part              | Task 11: the same statement also removes the fingerprints of the linkers whose `graph_link_writes` rows it deleted. Nothing else is fixed a second way.                                                                                                    |
| 3. `buildIndex(docs, context?)` and `linkHash(links, linker, exports?)`                                                                                            | Task 7: both service linkers ignore `context`. Task 14: their calls pass no export table.                                                                                                                                                                  |
| 4. The orphan job runs Plan 7's exports sweep before Plan 8's sweep; `EXTERNAL_LINK_KINDS` is the union of `externalKinds` only                                    | Task 14: `deleteOrphans`, then the exports sweep, then `sweepExternalLinks`. Task 13: `EXTERNAL_LINK_KINDS` is `["deploy"]`. Test `the orphan job sweeps exports before external facts, and a source behind on both gets one link run`.                    |
| 5. `recordGraphLinkState` already takes `exportsDigest`; Plan 8 adds its two fields beside it                                                                      | Tasks 10 and 11: `external_digest` and `linker_fingerprints` columns beside Plan 7's `exports_digest`; the argument gains `externalDigest` and `linkerFingerprints`.                                                                                       |
| 6. `LINK_FACT_KINDS` is unchanged by Plan 7; Plan 8 appends `deploy`                                                                                               | Task 1. Export tables stay outside link facts.                                                                                                                                                                                                             |

Plan 7's extension point is used as it states it: `service-link` (`indexKinds` and `externalKinds` `["deploy"]`, `indexFields` `{ deploy: ["*"] }`, `writesFor` `"code"`, `needsMarkdown: false`) and `service-config-link` (the same, `writesFor` `"deploy"`), edges `calls_host`, `calls_service` and `uses_queue`, `confidence: "exact"` only, both appended to `GRAPH_LINKERS`.

## Contradictions with Plan 7 (resolved)

1. **Literal context (U1).** Resolved: Plan 5 Task 11 and Plan 7 (version-2 literal facts, `CODE_EXTRACTOR_VERSION = 2`) take U1, and Plan 7's "Interfaces Plan 8 builds on" now says code documents are re-extracted once for it.
2. **The parser bullet.** Resolved: Plan 7's "Interfaces Plan 8 builds on" now names all four formats, with Bicep and Helm values by name and Kubernetes YAML and ARM JSON by content (Task 9 here, Deviation 6).

## Review Focus

1. **The cross-repo leak, in every format (release blocker).** A user who reads repo A but not repo B gets, from every service tool, `graph_neighbors` and `findNode`, exactly what they would get if B did not exist. This holds whichever of the six formats B declares in. Tests:
   - Task 17, `alice's answers are identical with and without repo B (<format>)`;
   - Task 17, `a user who reads A but not B learns nothing of B through service calls`.
2. **Declarations are the only evidence on host, queue and service nodes.** Tests:
   - Task 13, `only the deploy builder writes host, queue and service node evidence`;
   - Task 7, `linkers write edges only, between declared nodes`.
3. **Each format follows the same rule.** Evidence sits at the declaring line, and no setting value is stored. Test: Task 6, `<format>: evidence points at the declaring line and holds no setting value`, for each of the six formats.
4. **Exact means exact.** Tests:
   - Task 1, `urlHost keeps exactly the host and rejects everything else`;
   - Task 7, `matches hosts exactly and nothing else`.
5. **Queue names need a queue context.** Tests:
   - Task 7, `"events" as a bare string does not link`;
   - Task 7, `"events" passed to a ServiceBus sender links`;
   - Task 7, `"events" under a key that names a queue links`;
   - Task 7, `each QUEUE_CALLS row links in its language and not at another argument`;
   - Task 7, `version-1 code facts never link a queue`.
6. **Repo-local names stay in their repo.** Tests:
   - Task 7, `a repo-local name never matches another repo's code`;
   - Task 14, `a compose service name links only within its own repo`.
7. **No value or credential reaches the graph.** Tests:
   - Task 2, `settings keep the setting name and the URL's host, never the value`;
   - Task 7, `no evidence detail holds a URL, a value or a credential`.
8. **Templated and computed values are skipped and counted, never guessed.** Tests:
   - Task 2, `an interpolated name, a for_each app and a dynamic env block are skipped and counted`;
   - Task 3, `expressions and interpolated names are skipped and counted`;
   - Task 4, `a document with template syntax is skipped and counted`;
   - Task 5, `only scaffold keys are read and templated values are skipped`.
9. **A removed declaration hides the edge at once.** Test: Task 14, `a host removed from repo B hides A's edge at once and drops it after the sweep`.
10. **The cross-repo re-link converges and is bounded.** Tests:
    - Task 14, `a host added in repo B re-links repo A through the sweep`;
    - Task 14, `a second run writes nothing`;
    - Task 14, `code-link is skipped when only another repo's deploy facts changed`;
    - Task 14, `code-xrepo re-runs when a declared export table changes and service-link does not`;
    - Task 14, `the orphan job sweeps exports before external facts, and a source behind on both gets one link run`.
11. **A rebuild must not lose links.** Tests:
    - Task 11, `a full replace that clears link writes resets the source and those linkers' fingerprints`;
    - Task 14, `a re-extracted deploy file gets its config links back`.
12. **Static tokens and the switch.** Tests:
    - Task 16, `a static token and an admin static token get USER_IDENTITY_REQUIRED from both service tools`;
    - Task 16, `service tools are registered only when GRAPH_ENABLED and GRAPH_CODE_TOOLS_ENABLED are both on`;
    - Task 16, `service routes answer 403 USER_IDENTITY_REQUIRED for static tokens`.
13. **Line numbers, and the parser and engine agreeing on which files are deploy files.** Tests:
    - Task 9, `test_a_terraform_file_with_a_leading_comment_keeps_its_line_numbers`;
    - Task 9, `test_kubernetes_and_arm_files_are_recognized_by_content`;
    - Task 13, `deployFormat agrees with the parser on every fixture`.
14. **The text route makes ordinary answers worse.** Then Task 9 does not ship. Gate: Task 9 Step 5.
15. **External reads respect the build switch.** Test: Task 11, `external pages exclude the source itself, unbuilt sources and inactive documents`.

---

## Part A: the engine (`~/dev/graphrag`)

### Task 1: Model 0.6.0 — edge kinds, deploy facts, external linker reads, source edges, service keys, URL hosts and queue keys

**Files:**

- Create: `src/url-host.ts`
- Modify: `src/model.ts`, `src/link.ts`, `src/linker.ts`, `src/keys.ts`, `src/store.ts`, `src/version.ts`, `package.json`, `src/index.ts`
- Test: `src/url-host.test.ts`, `src/link.test.ts`, `src/linker.test.ts`, `src/keys.test.ts`, `src/store.test.ts` (create it if Plan 7 did not)

**Interfaces:**

- Consumes: Plan 7 Tasks 2 and 6 (`LinkFacts`, `LINK_FACT_KINDS`, `validateLinkFacts`, `SourceLinker`, `LinkSourceDocument`, `assertLinkerRegistry`, `GraphStore` with `nodesByName` and `replaceLinkEvidence`).
- Produces:

```ts
// src/model.ts: appended, existing order unchanged
EDGE_KINDS = [...previous, "calls_host", "calls_service", "uses_queue"];

// src/url-host.ts
/** Lower-case, dot-separated labels of [a-z0-9_-]; no leading or trailing "-"; ≤ 253 chars. */
export function isHostName(host: string): boolean;
/** The host of a URL literal or setting value, or null ("Settled here", item 4). */
export function urlHost(value: string): string | null;
/** "Settled here", item 4. */
export function isQueueKey(key: string): boolean;

// src/keys.ts
export const DEPLOY_NAME_RE: RegExp; // /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
/** service:<repo>:<name>. RangeError when name fails DEPLOY_NAME_RE or repo is not a valid key part. */
export function deployServiceKey(repo: string, name: string): string;
/** Splits at the last ":"; null when the key is not a service key or the name fails DEPLOY_NAME_RE. */
export function parseDeployServiceKey(
  key: string,
): { repo: string; name: string } | null;

// src/link.ts
export const LINK_FACT_KINDS = ["code", "manifest", "ecfr", "deploy"] as const;
export const DEPLOY_FORMATS = [
  "compose",
  "terraform",
  "bicep",
  "arm",
  "kubernetes",
  "helm",
] as const;
export type DeployFormat = (typeof DEPLOY_FORMATS)[number];
export const MAX_DEPLOY_DECLARATIONS = 2_000; // per file, across every array below
export type DeployNameTuple = [name: string, service: string, line: number];
/** owner: a service name, or null when the repo owns the host. */
export type DeployHostTuple = [
  host: string,
  owner: string | null,
  line: number,
];
export type DeployQueueTuple = [name: string, line: number];
export type DeployConfigTuple = [
  service: string,
  setting: string,
  host: string,
  line: number,
];
export type DeployQueueConfigTuple = [
  service: string,
  setting: string,
  queue: string,
  line: number,
];
export interface DeployLinkFacts {
  kind: "deploy";
  version: 1;
  repo: string;
  path: string;
  format: DeployFormat;
  /** Names a service answers to only inside its own deployment network, lower-cased. Matched within the repo only. */
  localNames: DeployNameTuple[];
  /** Hosts other repos can reach, lower-cased. */
  hosts: DeployHostTuple[];
  /** Queue and topic names, exactly as declared. */
  queues: DeployQueueTuple[];
  /** URL-valued settings of a declared service: the setting's name and the URL's host, never the value. */
  config: DeployConfigTuple[];
  /** Settings whose name passes isQueueKey and whose value passes DEPLOY_NAME_RE. */
  queueConfig: DeployQueueConfigTuple[];
  /** Declarations skipped: a non-literal name or value, template syntax, or syntax outside the subset. */
  skipped: number;
  truncated: boolean;
}
export type LinkFacts =
  CodeLinkFacts | ManifestLinkFacts | EcfrLinkFacts | DeployLinkFacts;
// validateLinkFacts gains the deploy branch:
// - format is a DeployFormat;
// - every service and queue name matches DEPLOY_NAME_RE;
// - every setting matches /^[A-Za-z_][A-Za-z0-9_.-]{0,255}$/;
// - every local name and host passes isHostName;
// - lines ≥ 1; skipped ≥ 0; total entries ≤ MAX_DEPLOY_DECLARATIONS.

// src/linker.ts
export interface LinkSourceDocument<F extends LinkFacts = LinkFacts> {
  documentId: string;
  facts: F;
  markdown?: string;
  /** Set by the host on documents of other sources, read through externalKinds. */
  external?: boolean;
}
export interface SourceLinker<TIndex = unknown> {
  /* Plan 7's fields */
  /** Fact kinds the index also reads from every other built source. Each must be in indexKinds. */
  readonly externalKinds?: readonly LinkFactKind[];
}
// assertLinkerRegistry also rejects an externalKinds entry that is unknown, duplicated or missing from indexKinds.

// src/store.ts
export interface SourceEdgesQuery {
  /** Edges with at least one visible evidence row from a document of this source. */
  sourceId: string;
  edgeKinds: readonly EdgeKind[]; // 1..10
  limit: number; // 1..500
}
export interface SourceEdges {
  /** Each passes the full visible-edge rule; its evidence is every visible citation. */
  edges: VisibleEdge[];
  /** Both endpoints of every edge. */
  nodes: VisibleNode[];
  truncated: boolean;
}
export interface GraphStore<TVisibility> {
  /* Plan 1's and Plan 7's methods */
  edgesFromSource(
    visibility: TVisibility,
    query: SourceEdgesQuery,
  ): Promise<SourceEdges>;
}
```

`ENGINE_VERSION = "0.6.0"`, with `package.json` `"version": "0.6.0"`.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `urlHost keeps exactly the host and rejects everything else`. Cases:
    - `http://Orders-API:8080/v1?x=1` → `orders-api`;
    - `redis://user:pw@redis:6379` → `redis`;
    - `postgresql://${USER}@postgres:5432/db` → `postgres`;
    - `http://${HOST}:80` → null;
    - `http://[::1]:80` → null;
    - `http://10.0.0.1` → null;
    - `http://localhost:3000` → null;
    - `http://api.internal.` → `api.internal`;
    - `http://a:b:c` → null;
    - `http://api%2e` → null;
    - `not a url` → null.
  - `isQueueKey accepts queue and topic keys and nothing else`:
    - accepts `ORDERS_QUEUE`, `queue_name`, `queueName`, `topic`, `SERVICEBUS_TOPIC_NAME`;
    - rejects `queues`, `queueUrl`, `name`, `QUEUE_COUNT`.
  - `deployServiceKey round-trips with parseDeployServiceKey and rejects a name with ":" or a leading "-"`
  - `validateLinkFacts accepts deploy facts of every format and rejects a bad host, a bad name, a zero line and too many declarations`
  - `assertLinkerRegistry rejects externalKinds outside indexKinds, unknown or duplicated`
  - `a GraphStore without edgesFromSource does not compile` (a `// @ts-expect-error` on a fake store literal)
  - `the new edge kinds are edge kinds and the old order is unchanged`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- url-host link linker keys store`. Expected: FAIL.
- [ ] **Step 3: Implement** and export every name from `src/index.ts`. Give any in-memory fake `GraphStore` in the engine's tests an `edgesFromSource` that returns empty results.
- [ ] **Step 4: Run them to verify they pass.** Run `pnpm test && pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add src/url-host.ts src/url-host.test.ts src/model.ts src/link.ts src/link.test.ts src/linker.ts src/linker.test.ts src/keys.ts src/keys.test.ts src/store.ts src/store.test.ts src/version.ts package.json src/index.ts
git commit -m "feat: deploy link facts, external linker reads, source edges and service-call edge kinds"
```

### Task 2: The shared lined-value tree, the YAML subset, format detection, Compose and Terraform

**Files:**

- Create: `src/deploy/lined.ts`, `src/deploy/yaml.ts`, `src/deploy/types.ts`, `src/deploy/format.ts`, `src/deploy/compose.ts`, `src/deploy/terraform.ts`
- Modify: `src/index.ts`
- Test: `src/deploy/yaml.test.ts`, `src/deploy/format.test.ts`, `src/deploy/compose.test.ts`, `src/deploy/terraform.test.ts`, plus fixtures under `src/deploy/fixtures/` (`compose.yml`, `apps.tf`)

**Interfaces:**

- Consumes: Task 1.
- Produces:

```ts
// src/deploy/lined.ts: one tree for YAML, JSON and Bicep, every value with its 1-based line
export type LinedValue =
  | { t: "str"; v: string; line: number }
  | { t: "scalar"; line: number } // number, boolean or null
  | { t: "expr"; line: number } // not a literal: interpolation, reference, function call, ARM "[…]", Helm "{{"
  | { t: "unsupported"; line: number } // YAML anchor, alias, merge key, flow collection, block scalar
  | {
      t: "obj";
      line: number;
      entries: { key: string; keyLine: number; value: LinedValue }[];
    }
  | { t: "arr"; line: number; items: LinedValue[] };
export function at(
  v: LinedValue | undefined,
  ...path: (string | number)[]
): LinedValue | undefined;
/** The literal string at `v`, or null (expr, unsupported or not a string). */
export function literal(v: LinedValue | undefined): string | null;

// src/deploy/yaml.ts
/** Block-style YAML subset, every document of a multi-document stream. CRLF tolerated; # comments ignored.
 *  Plain, single- and double-quoted scalars are str. Anchors, aliases, merge keys, flow collections and
 *  block scalars are `unsupported`. A scalar containing "{{" is `expr`. */
export function parseYamlDocuments(text: string): LinedValue[];

// src/deploy/types.ts
export interface DeployServiceDecl {
  name: string;
  line: number;
  localNames: { name: string; line: number }[];
  hosts: { name: string; line: number }[];
  config: { setting: string; host: string; line: number }[];
  queueConfig: { setting: string; queue: string; line: number }[];
}
export interface DeployManifest {
  format: DeployFormat;
  services: DeployServiceDecl[];
  /** Hosts the repo owns (no service named). */
  repoHosts: { name: string; line: number }[];
  queues: { name: string; line: number; resource: string }[];
  skipped: number;
  truncated: boolean;
}
/** Shared by every format: a setting becomes config (URL value) or queueConfig (isQueueKey name). */
export function readSetting(
  decl: DeployServiceDecl,
  name: string,
  value: string,
  line: number,
): void;

// src/deploy/format.ts
/** In order:
 *  - compose: base name docker-compose.yml|yaml, compose.yml|yaml, docker-compose.<x>.yml|yaml or compose.<x>.yml|yaml;
 *  - helm: base name values.yml|yaml, values-<x>.yml|yaml or values.<x>.yml|yaml;
 *  - terraform: *.tf;
 *  - bicep: *.bicep;
 *  - arm: *.json whose first 4 KB holds a "$schema" value containing "deploymentTemplate.json#";
 *  - kubernetes: *.yml|yaml with a column-0 "apiVersion:" line and a column-0 "kind:" line;
 *  - otherwise null. */
export function deployFormat(path: string, text: string): DeployFormat | null;
export function parseDeployManifest(
  format: DeployFormat,
  text: string,
): DeployManifest;
// src/deploy/compose.ts
export function parseCompose(text: string): DeployManifest;
// src/deploy/terraform.ts
export function parseTerraform(text: string): DeployManifest;
```

**Compose** (over `parseYamlDocuments`; first document only):

- The services are the keys under `services`. A key that fails `DEPLOY_NAME_RE` adds 1 to `skipped`.
- Each service's local names are its key, `hostname`, `container_name` and every `networks.<net>.aliases[]`, lower-cased, each with its own line.
- `environment` is read in map form (`KEY: value`) or list form (`- KEY=value`). Each entry goes through `readSetting`.
- An `unsupported` or `expr` node where a name or setting is expected adds 1 to `skipped`.

**Terraform** (its own line-aware scanner):

- **The scanner** handles:
  - strings, where `${` or `%{` makes a string non-literal;
  - heredocs `<<EOF` and `<<-EOF`;
  - comments `#`, `//` and `/* */`;
  - brace depth.
- **Blocks.** A top-level `resource "<type>" "<label>" {` opens a resource. Nested `<ident> {` and `dynamic "<ident>" {` open blocks. A one-line block adds 1 to `skipped`.
- **Attributes** are `<ident> = <expr>` on one line. An attribute is literal only when `<expr>` is exactly one non-interpolated string.
- **`azurerm_container_app`:**
  - a literal top-level `name` is a service;
  - with an `ingress` block, that name is also a host the service owns;
  - every `template` → `container` → `env` block with a literal `name` and `value` goes through `readSetting`;
  - a `dynamic "env"` block adds 1 to `skipped`.
- **`azurerm_servicebus_queue`, `azurerm_servicebus_topic`, `azurerm_storage_queue`:** a literal `name` is a queue.
- **A non-literal `name`**, or a literal one that fails `DEPLOY_NAME_RE`, adds 1 to `skipped`.

Every parser stops at `MAX_DEPLOY_DECLARATIONS` and sets `truncated`. None ever returns a setting's value, except a queue name under `isQueueKey`.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `parseYamlDocuments keeps lines across documents and marks anchors, flow collections and block scalars unsupported`
  - `deployFormat picks every format by name or content and nothing else`:
    - matches: `docker/docker-compose.yml`, `docker/compose.prod.yml`, `charts/api/values-prod.yaml`, `infra/apps.tf`, `infra/main.bicep`, `azuredeploy.json` (with the schema), `k8s/orders.yaml` (with `apiVersion` and `kind`);
    - no match: `values.json`, `main.tfvars`, `apps.tf.json`, `.github/workflows/ci.yml`, `composer.json`, `package.json`, `openapi.yaml`, `azuredeploy.parameters.json`.
  - `reads compose services, hostnames, container names and aliases with their lines` (fixture `compose.yml`)
  - `settings keep the setting name and the URL's host, never the value`: `DATABASE_URL: postgresql://u:secret@postgres:5432/db` gives `{ setting: "DATABASE_URL", host: "postgres" }`, and `JSON.stringify(manifest)` contains neither `secret` nor `5432/db`.
  - `a setting whose name names a queue keeps the queue name`: `ORDERS_QUEUE: order-events`.
  - `an interpolated name, a for_each app and a dynamic env block are skipped and counted`: Terraform `name = "ca-${each.key}"`, `name = var.app_name` and `dynamic "env" {}` each add 1 to `skipped` and declare nothing.
  - `reads a container app with ingress as a service and a host, and without ingress as a service only` (fixture `apps.tf`)
  - `reads servicebus queues and topics and storage queues by literal name`
  - `braces in strings, heredocs and comments do not move the block depth`
  - `stops at MAX_DEPLOY_DECLARATIONS and sets truncated`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- deploy/yaml deploy/format deploy/compose deploy/terraform`. Expected: FAIL.
- [ ] **Step 3: Implement** and export `deployFormat`, `parseDeployManifest`, `DeployManifest`, `DeployServiceDecl`, `LinedValue` and `parseYamlDocuments`. `parseDeployManifest` throws for the formats whose parsers Tasks 3–5 add, until they do.
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add src/deploy/lined.ts src/deploy/yaml.ts src/deploy/yaml.test.ts src/deploy/types.ts src/deploy/format.ts src/deploy/format.test.ts src/deploy/compose.ts src/deploy/compose.test.ts src/deploy/terraform.ts src/deploy/terraform.test.ts src/deploy/fixtures/compose.yml src/deploy/fixtures/apps.tf src/index.ts
git commit -m "feat: deploy-format detection, a line-aware YAML subset, compose and terraform parsers"
```

### Task 3: Bicep and ARM parsers

**Files:**

- Create: `src/deploy/json-lines.ts`, `src/deploy/bicep.ts`, `src/deploy/azure-resources.ts`
- Modify: `src/deploy/format.ts` (`parseDeployManifest` dispatches `bicep` and `arm`)
- Test: `src/deploy/json-lines.test.ts`, `src/deploy/bicep.test.ts`, `src/deploy/arm.test.ts`, fixtures `src/deploy/fixtures/main.bicep` and `src/deploy/fixtures/azuredeploy.json`

**Interfaces:**

- Consumes: Task 2 (`LinedValue`, `DeployManifest`, `readSetting`).
- Produces:

```ts
// src/deploy/json-lines.ts
/** Strict JSON to LinedValue. A string starting with "[" (an ARM expression) is `expr`, except "[[", the
 *  escape for a literal "[". Throws SyntaxError on invalid JSON. */
export function parseJsonLines(text: string): LinedValue;

// src/deploy/bicep.ts
/** Bicep subset to a resource list. Handles '…' strings (\' escapes; ${…} makes a string `expr`),
 *  ''' multi-line strings, // and /* */ comments, multi-line objects and arrays, and one-line objects with commas.
 *  Each `resource <sym> '<type>@<apiVersion>' = { … }` becomes one entry, nested child resources with their
 *  type joined to the parent's. `existing` resources, modules and loops (`[for …]`) are skipped and counted. */
export function parseBicepResources(text: string): {
  resources: { type: string; body: LinedValue; line: number }[];
  skipped: number;
};
export function parseBicep(text: string): DeployManifest;

// src/deploy/azure-resources.ts: one walker for ARM and Bicep
/** The resource types read, case-insensitive:
 *  - Microsoft.App/containerApps: literal name → service; properties.configuration.ingress present → host;
 *    properties.template.containers[].env[] literal name and value → readSetting;
 *  - Microsoft.ServiceBus/namespaces/queues, Microsoft.ServiceBus/namespaces/topics,
 *    Microsoft.Storage/storageAccounts/queueServices/queues: the last "/" segment of a literal name → queue.
 *  A non-literal name, or one failing DEPLOY_NAME_RE, adds 1 to skipped. */
export function readAzureResources(
  resources: readonly { type: string; body: LinedValue; line: number }[],
  format: "bicep" | "arm",
): DeployManifest;
/** ARM: resources[] at the top level and nested resources[] with relative types, joined to the parent's. */
export function parseArm(text: string): DeployManifest;
```

- [ ] **Step 1: Write the failing tests.** Tests (fixtures hold one container app with ingress and two `env` entries, one without ingress, a Service Bus namespace with a child queue and topic, and a storage queue):
  - `bicep: reads container apps, hosts, settings and queues with their lines`
  - `arm: reads container apps, hosts, settings and queues with their lines`
  - `arm and bicep fixtures that declare the same resources give equal manifests, lines aside`
  - `expressions and interpolated names are skipped and counted`:
    - Bicep `name: '${prefix}-api'`, `name: appName` and `[for … ]`;
    - ARM `"name": "[parameters('app')]"` and `"[concat(…)]"`.
  - `a child queue's type joins its parent's, and "ns/orders" names queue orders`
  - `settings keep the setting name and the URL's host, never the value` (Bicep and ARM)
  - `invalid JSON yields an empty manifest with skipped 1`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- deploy/json-lines deploy/bicep deploy/arm`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add src/deploy/json-lines.ts src/deploy/json-lines.test.ts src/deploy/bicep.ts src/deploy/bicep.test.ts src/deploy/arm.test.ts src/deploy/azure-resources.ts src/deploy/format.ts src/deploy/fixtures/main.bicep src/deploy/fixtures/azuredeploy.json
git commit -m "feat: bicep and arm deploy-manifest parsers"
```

### Task 4: The Kubernetes parser

**Files:**

- Create: `src/deploy/kubernetes.ts`
- Modify: `src/deploy/format.ts`
- Test: `src/deploy/kubernetes.test.ts`, fixture `src/deploy/fixtures/k8s.yaml` (a multi-document file with a `Service` and `Deployment` in namespace `shop`, a `Service` with no namespace, an `Ingress` with two rules and a TLS block, and a `CronJob`)

**Interfaces:**

- Consumes: Task 2 (`parseYamlDocuments`, `LinedValue`, `readSetting`).
- Produces:

```ts
/** Every document of the stream. A document containing an `expr` ("{{") anywhere is skipped and counted. */
export function parseKubernetes(text: string): DeployManifest;
```

How it reads each kind (by literal `kind`; any `apiVersion`):

- **`Service`:**
  - `metadata.name` is a service, and also its local name;
  - with a literal `metadata.namespace` `ns`, the hosts `<name>.<ns>`, `<name>.<ns>.svc` and `<name>.<ns>.svc.cluster.local` are owned by it.
- **`Deployment`, `StatefulSet`, `DaemonSet`, `Job`:** `metadata.name` is a service. Each `spec.template.spec.containers[].env[]` and `initContainers[].env[]` with a literal `name` and `value` goes through `readSetting`. `valueFrom` is ignored.
- **`CronJob`:** the same, under `spec.jobTemplate.spec.template.spec`.
- **`Ingress`:**
  - every literal `spec.rules[].host` without `*` is a host;
  - its owners are the distinct literal `spec.rules[].http.paths[].backend.service.name` of that rule, each declared as a service at its line;
  - a rule with no literal backend gives the host to the repo;
  - `spec.tls[].hosts[]` entries get the owners of the rule with the same host, else the repo.
- **Any other kind** is ignored without counting.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `reads services, namespaced hosts, workload settings and ingress hosts with their lines` (fixture)
  - `a service without a namespace is repo-local only`
  - `an ingress host is owned by each literal backend, else by the repo`
  - `wildcard ingress hosts are skipped and counted`
  - `a document with template syntax is skipped and counted, and the other documents are read`
  - `settings keep the setting name and the URL's host, never the value`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- deploy/kubernetes`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add src/deploy/kubernetes.ts src/deploy/kubernetes.test.ts src/deploy/format.ts src/deploy/fixtures/k8s.yaml
git commit -m "feat: kubernetes deploy-manifest parser"
```

### Task 5: The Helm values parser

**Files:**

- Create: `src/deploy/helm.ts`
- Modify: `src/deploy/format.ts`
- Test: `src/deploy/helm.test.ts`, fixtures `src/deploy/fixtures/values.yaml` (scaffold `ingress` with two hosts and TLS, `fullnameOverride: orders-api`) and `src/deploy/fixtures/values-noname.yaml`

**Interfaces:**

- Consumes: Task 2.
- Produces:

```ts
/** A values file, read for the helm-create scaffold keys only ("Settled here", item 2). */
export function parseHelmValues(text: string): DeployManifest;
```

How it behaves:

- A literal `fullnameOverride` that passes `DEPLOY_NAME_RE` is a service at its line.
- Literal `ingress.hosts[].host` and `ingress.tls[].hosts[]` entries without `*` are hosts. The `fullnameOverride` service owns them, or the repo (`repoHosts`) owns them when there is no such service.
- An `expr` or `unsupported` value at those keys adds 1 to `skipped`.
- No other key is read: not `service.name`, not `env`, not `image`. Chart templates reach Task 4 through `deployFormat`'s content rule and are skipped there if they contain `{{`.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `reads ingress hosts owned by fullnameOverride` (fixture `values.yaml`)
  - `without fullnameOverride the repo owns the hosts` (fixture `values-noname.yaml`)
  - `only scaffold keys are read and templated values are skipped`: `service.name`, `env` and `extraEnv` declare nothing, and `host: "{{ .Values.domain }}"` adds 1 to `skipped`.
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- deploy/helm`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add src/deploy/helm.ts src/deploy/helm.test.ts src/deploy/format.ts src/deploy/fixtures/values.yaml src/deploy/fixtures/values-noname.yaml
git commit -m "feat: helm values parser for scaffold ingress hosts"
```

### Task 6: The deploy builder

**Files:**

- Create: `src/deploy/builder.ts`
- Modify: `src/index.ts`
- Test: `src/deploy/builder.test.ts`

**Interfaces:**

- Consumes: Tasks 1–5; Plan 2's `GraphBuilder` and `BuilderInput`; Plan 7's `RepoFileInput` and `GraphBuilder.linkFacts`.
- Produces:

```ts
export const DEPLOY_BUILDER_NAME = "deploy";
export const DEPLOY_BUILDER_VERSION = 1;
export function createDeployBuilder(): GraphBuilder;
```

How it behaves:

- **`appliesTo(input)`**: `input.repoFile !== undefined && deployFormat(input.repoFile.path, input.markdown) !== null`. That is disjoint from the other builders:
  - the code builder runs only on a `CodeStructure`, which exists only for Plan 5's seven languages;
  - the manifest builder runs only on `manifestFormat`'s names;
  - Plan 9's `pages` builder runs only on markdown.
- **`build(input)`** parses with `parseDeployManifest`. With `r = repoFile.repo` and `p = repoFile.path`, it writes:
  - `repo:<r>` and `file:<r>:<p>`. The file has home evidence on line 1 with `detail: { format }`. Repo `contains` file.
  - Per service: `deployServiceKey(r, name)` with home evidence at its line and `detail: { format }`. File `defines` service.
  - Per host: `hostKey(host)` with home evidence at its line and `detail: { format }`. Its owning service, or the repo for `repoHosts`, `owns` it.
  - Per queue: `queueKey(name)` with home evidence at its line and `detail: { format, resource }`. Repo `owns` queue.
  - Every evidence row has `confidence: "exact"` and `builder: "deploy"`. Edge evidence sits at the line of the declaration it records.
- **`linkFacts(input)`** always returns a `DeployLinkFacts` for a deploy file, even an empty one, so a file that loses its declarations changes the digest.
- **Settings are not linked here.** They become `config` and `queueConfig` facts, which Task 7's `service-config-link` links, because it can see other files and repos.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `applies to every deploy format's fixture and to nothing else`: not to `package.json`, not to `src/a.ts`, not to a non-git document.
  - `<format>: evidence points at the declaring line and holds no setting value`. Run with `describe.each(DEPLOY_FORMATS)` over Tasks 2–5's fixtures, each with a leading comment block where the format allows one. Every evidence line equals the fixture's declaring line. The serialized graph and facts contain none of the fixtures' secret markers (`secret`, `pw`).
  - `builds service, host and queue nodes with owns and defines edges, and repo-owned hosts`
  - `two repos' services with one name are two nodes`
  - `emits deploy link facts, empty for a file with no declarations`
  - `every format's document graph validates` (Plan 1's `validateDocumentGraph`)
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- deploy/builder`. Expected: FAIL.
- [ ] **Step 3: Implement** and export from `src/index.ts`.
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add src/deploy/builder.ts src/deploy/builder.test.ts src/index.ts
git commit -m "feat: deploy builder for services, hosts and queues in six formats"
```

### Task 7: The queue-call table and the service linkers

Starts after U1 has landed. Otherwise, skip the code-queue branch as U1 describes.

**Files:**

- Create: `src/deploy/queue-calls.ts`, `src/deploy/service-index.ts`, `src/deploy/linker.ts`
- Modify: `src/index.ts`
- Test: `src/deploy/queue-calls.test.ts`, `src/deploy/service-index.test.ts`, `src/deploy/linker.test.ts`

**Interfaces:**

- Consumes: Tasks 1–6; Plan 7's `SourceLinker`, `LinkGraph`, `validateLinkGraph`, `MAX_LINK_EVIDENCE_PER_DOCUMENT`, `CodeLinkFacts` (version 2 with U1's `LiteralTuple`), `DefTuple`, `symbolKey`, `fileKey`, `CodeLanguage`.
- Produces:

```ts
// src/deploy/queue-calls.ts
export interface QueueCall {
  languages: readonly CodeLanguage[];
  callee: string;
  arg: number;
}
export const QUEUE_CALLS: readonly QueueCall[]; // "Settled here", item 4
/** Whether a literal with this callee and argument index, in a file of this language, is a queue argument. */
export function isQueueCall(
  language: CodeLanguage,
  callee: string | null,
  argIndex: number | null,
): boolean;

// src/deploy/service-index.ts
export interface ServiceIndex {
  /** repo → local name → the one service that answers to it, or null when two services claim it. */
  local: Map<string, Map<string, string | null>>;
  /** Global hosts declared anywhere (own source and external). */
  hosts: Set<string>;
  /** Queue and topic names declared anywhere, case kept. */
  queues: Set<string>;
}
/** Local names come only from documents without `external`; hosts and queues from all. */
export function buildServiceIndex(
  docs: readonly LinkSourceDocument[],
): ServiceIndex;

// src/deploy/linker.ts
export const SERVICE_LINKER_NAME = "service-link";
export const SERVICE_CONFIG_LINKER_NAME = "service-config-link";
export const SERVICE_LINKER_VERSION = 1;
export const SERVICE_CONFIG_LINKER_VERSION = 1;
/** indexKinds ["deploy"], externalKinds ["deploy"], indexFields { deploy: ["*"] }, writesFor "code", needsMarkdown false.
 *  Neither publishesExports nor readsPackageExports; buildIndex(docs, context?) ignores context (Plan 7 Task 6). */
export function createServiceLinker(): SourceLinker<ServiceIndex>;
/** indexKinds ["deploy"], externalKinds ["deploy"], indexFields { deploy: ["*"] }, writesFor "deploy", needsMarkdown false. */
export function createServiceConfigLinker(): SourceLinker<ServiceIndex>;
```

How they behave (the rules of "Settled here", item 4):

- **`service-link`**, for a code document, goes through its `literals` in order:
  - **`url`:**
    - a repo-local name for exactly one service → `calls_service`;
    - else a declared global host → `calls_host`;
    - else count it `unresolved`;
    - a local name claimed by two services counts `ambiguous` and links nothing.
  - **`name`, only when `facts.version >= 2`:** if `queues.has(value)` and either `isQueueCall(language, callee, argIndex)` (`detail.via = "queue-call"`) or `isQueueKey(key)` (`"queue-key"`) → `uses_queue`. Otherwise nothing, and nothing is counted.
  - **`route`:** ignored.
  - **The edge source** is the innermost definition containing the line, else the file.
  - **Evidence:** `lineStart = lineEnd = line`, `confidence: "exact"`. Identical `(edge, line)` pairs are written once.
- **`service-config-link`**, for a deploy document, links from `deployServiceKey(repo, service)`:
  - a `config` host goes the same way as a URL literal;
  - a `queueConfig` queue with `queues.has(queue)` → `uses_queue`;
  - `detail: { via: "config", setting }`;
  - a service that resolves to itself is skipped.
- **Both:**
  - write edges only; `replaceLinkEvidence` drops any edge whose endpoint is missing;
  - stop at `MAX_LINK_EVIDENCE_PER_DOCUMENT` and count the rest `dropped`.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `"events" as a bare string does not link`. Declared queue `events`; TypeScript literal `["events", "name", 3, null, null, null]` → no edge.
  - `"events" passed to a ServiceBus sender links`. TypeScript `["events", "name", 3, "client.createSender", 0, null]` → `uses_queue` to `queue:events`, with `via: "queue-call"`. C# `CreateSender`, Python `get_queue_sender` and Go `NewSender` give the same.
  - `"events" under a key that names a queue links`: `key: "queue_name"` (Python keyword) and `key: "ORDERS_QUEUE"` (a constant) link with `via: "queue-key"`; `key: "label"` does not.
  - `each QUEUE_CALLS row links in its language and not at another argument`: table-driven over `QUEUE_CALLS`. The row's language and index link. Index `arg + 1` doesn't, and a language not in the row doesn't.
  - `version-1 code facts never link a queue`
  - `a queue context with an undeclared or differently cased name does not link`: `Events`, `event`.
  - `matches hosts exactly and nothing else`. With declared host `orders-api`:
    - `http://orders-api/v1` and `https://ORDERS-API:443` link;
    - `http://orders-api.svc`, `http://my-orders-api` and `http://orders-ap` do not.
  - `a namespaced kubernetes host and an ingress host link from any repo`
  - `a repo-local name never matches another repo's code`: Compose and Kubernetes short names from an external document never link.
  - `a local name claimed by two services links nothing and counts ambiguous`
  - `a local name wins over a global host of the same name`
  - `a call site starts at the innermost definition containing it, else the file`
  - `config links a service to another service in its repo, to a global host or to a queue, never to itself`
  - `no evidence detail holds a URL, a value or a credential`: the canonical link graph of a document with `"postgresql://u:secret@postgres/db"` contains no `secret` and no `postgresql`.
  - `linkers write edges only, between declared nodes`: every edge endpoint is a key the index was built from, or the document's own file or symbol, and `validateLinkGraph` passes.
  - `stops at MAX_LINK_EVIDENCE_PER_DOCUMENT and counts the rest dropped`
  - `both linkers pass assertLinkerRegistry next to every builder and Plan 7's linkers`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- deploy/queue-calls deploy/service-index deploy/linker`. Expected: FAIL.
- [ ] **Step 3: Implement** and export from `src/index.ts`.
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add src/deploy/queue-calls.ts src/deploy/queue-calls.test.ts src/deploy/service-index.ts src/deploy/service-index.test.ts src/deploy/linker.ts src/deploy/linker.test.ts src/index.ts
git commit -m "feat: service-link and service-config-link with exact hosts and queue names in a queue context"
```

### Task 8: Pack engine 0.6.0

**Files:**

- Modify: `CLAUDE.md`, whose `pack:vendor` line names the tarball version

- [ ] **Step 1: Verify.** Run `pnpm test && pnpm typecheck`. Expected: PASS, with any pre-existing failures as Plan 7 Task 1 recorded them.
- [ ] **Step 2: Pack.** Run `pnpm pack:vendor`. Expected: `dist-pack/graphrag-engine-0.6.0.tgz`. Record `sha256sum dist-pack/graphrag-engine-0.6.0.tgz` for Task 13.
- [ ] **Step 3: Check the exports.** Run `tar -xzOf dist-pack/graphrag-engine-0.6.0.tgz package/dist/index.d.ts | grep -E "createDeployBuilder|deployFormat|createServiceLinker|createServiceConfigLinker|deployServiceKey|parseDeployServiceKey|urlHost|isQueueKey|QUEUE_CALLS|edgesFromSource|DeployLinkFacts|externalKinds"`. Expected: every name is present.
- [ ] **Step 4: Commit**

```bash
git add CLAUDE.md
git commit -m "chore: pack engine 0.6.0"
```

### Interfaces Part B builds on (engine 0.6.0)

- **Edge kinds:** `calls_host`, `calls_service`, `uses_queue`.
- **Facts:** `LINK_FACT_KINDS` with `deploy`; `DeployLinkFacts`, `DEPLOY_FORMATS`, `MAX_DEPLOY_DECLARATIONS`.
- **The builder:** `createDeployBuilder`, `DEPLOY_BUILDER_NAME`, `deployFormat(path, text)`, `parseDeployManifest`.
- **Linkers:** `createServiceLinker`, `createServiceConfigLinker`, `SERVICE_LINKER_NAME`, `SERVICE_CONFIG_LINKER_NAME`, `QUEUE_CALLS`, `SourceLinker.externalKinds`, `LinkSourceDocument.external`.
- **Keys and names:** `deployServiceKey`, `parseDeployServiceKey`, `DEPLOY_NAME_RE`, `urlHost`, `isHostName`, `isQueueKey`, plus Plan 1's `hostKey` and `queueKey`.
- **Store:** `GraphStore.edgesFromSource`, `SourceEdgesQuery`, `SourceEdges`.

---

## Part B: generic-rag build and link (`~/dev/generic-rag-graph-service-calls`)

### Task 9: The parser returns deploy manifests byte for byte (gated by `pnpm eval`)

**Files:**

- Modify: `services/parser-py/app/code/parse_text.py`, `services/parser-py/README.md`, `services/parser-py/AGENTS.md`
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

- Consumes: Plan 7 Task 11 (`TEXT_CONFIG_NAMES`, `TEXT_CONFIG_PATTERNS`, `is_text_config`, `parse_text_config_file`).
- Produces:
  - `TEXT_CONFIG_NAMES` gains `docker-compose.yml`, `docker-compose.yaml`, `compose.yml`, `compose.yaml`, `values.yaml` and `values.yml`.
  - `TEXT_CONFIG_PATTERNS` gains `docker-compose.*.yml`, `docker-compose.*.yaml`, `compose.*.yml`, `compose.*.yaml`, `values-*.yaml`, `values-*.yml`, `values.*.yaml`, `values.*.yml`, `*.tf` and `*.bicep`.
  - `is_deploy_text(fname: str, text: str) -> bool`. It is true for:
    - a `.yaml` or `.yml` base name whose text has a line matching `^apiVersion:[ \t]*\S` and a line matching `^kind:[ \t]*\S` (multiline, column 0);
    - a `.json` base name whose first 4,096 characters contain a `"$schema"` value with `deploymentTemplate.json#`.
  - `parse_text_config_file` takes the verbatim route when `is_text_config(fname)` is true, or when the strict-UTF-8 decoded text passes `is_deploy_text`. Plan 7's other conditions are unchanged: no `\x00`, at most `max_code_bytes()`, and a leading U+FEFF removed.

  These rules equal the engine's `deployFormat`. A comment in `parse_text.py` points at the engine's `src/deploy/format.ts`, and Task 13 tests that the two agree.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `test_compose_files_come_back_byte_for_byte`: `"# comment\n\nservices:\n  parser:\n    image: x\n"` as `docker/compose.prod.yml`. `markdown` equals the input, and `record_markitdown` saw no call.
  - `test_a_terraform_file_with_a_leading_comment_keeps_its_line_numbers`, and the same for `main.bicep` and `values.yaml`.
  - `test_kubernetes_and_arm_files_are_recognized_by_content`:
    - `k8s/orders.yaml` with `apiVersion`/`kind` and `azuredeploy.json` with the schema come back verbatim;
    - `.github/workflows/ci.yml`, `openapi.yaml`, `azuredeploy.parameters.json` and `tsconfig.json` go through MarkItDown.
  - `test_deploy_names_match`: the same match and no-match lists as the engine's `deployFormat picks every format by name or content and nothing else`.
- [ ] **Step 2: Run them to verify they fail.** From `services/parser-py`, run `python -m pytest tests/test_parse_text.py -v`. Expected: FAIL.
- [ ] **Step 3: Implement**, then run `python -m pytest tests/ -v`. Expected: PASS. Then check that the OpenAPI document didn't change: `python -m scripts.export_openapi && git diff --exit-code openapi.json`.
- [ ] **Step 4: Note the re-parse.** Deploy files already stored keep MarkItDown's text until their next sync re-parses them. Plan 6's git sources sync from scratch, so they need no backfill. Say so in `services/parser-py/AGENTS.md`.
- [ ] **Step 5: The eval gate.** Run `pnpm eval` on this branch and on its base (`feat/graph-code` or `origin/main`), against the same seeded corpus. Record both result lines in the commit body. If any metric drops, stop. This task does not ship, and the deploy builder's line numbers fall back to MarkItDown's text. Tell the owner.
- [ ] **Step 6: Commit**

```bash
git add services/parser-py/app/code/parse_text.py services/parser-py/tests/test_parse_text.py services/parser-py/README.md services/parser-py/AGENTS.md
git commit -m "feat(parser): return deploy manifests byte for byte" -m "pnpm eval before: <result line>" -m "pnpm eval after: <result line>"
```

### Task 10: Migration — the deploy fact kind, the kind index and link-state columns

**Files:**

- Create: `packages/db/drizzle/00NN_graph_service_calls.sql`
- Modify: `packages/db/drizzle/meta/_journal.json`, `packages/db/src/schema-graph-link.ts`, `packages/db/src/required-indexes.ts`
- Test: `packages/db/src/migration-guard.test.ts` (a new `00NN graph service calls` describe in the style of Plan 7's), `packages/db/src/required-indexes.test.ts`, `packages/db/src/graph-link-schema.live.test.ts`

**Interfaces:**

- Consumes: Plan 7 Task 12 (`graph_link_facts`, `graph_link_facts_kind_check`, `graph_link_state` with its `exports_digest` column, `graph_package_exports`, `REQUIRED_GRAPH_INDEXES`, `PROTECTED_OBJECTS`). The two new columns sit beside `exports_digest`; `graph_package_exports` is untouched.
- Produces:
  - Drizzle `graphLinkState` gains `externalDigest: text | null` and `linkerFingerprints: jsonb Record<string, string>`. The kind check on `graphLinkFacts` includes `deploy`.
  - `REQUIRED_GRAPH_INDEXES` gains `graph_link_facts_kind_document_idx`.

```sql
-- 00NN_graph_service_calls.sql — GraphRAG service-call links (D-<nn>). Hand-written, forward-only.
-- deploy: link facts from deploy manifests (Compose, Terraform, Bicep, ARM, Kubernetes, Helm values).
-- graph_link_facts_kind_document_idx: corpus-wide reads of one fact kind (the deploy digest and external pages).
-- graph_link_state.external_digest: the corpus digest of external fact kinds the last run used.
-- graph_link_state.linker_fingerprints: per linker, the fingerprint of its inputs at the last run.
ALTER TABLE graph_link_facts
  DROP CONSTRAINT graph_link_facts_kind_check,
  ADD CONSTRAINT graph_link_facts_kind_check CHECK (kind IN ('code', 'manifest', 'ecfr', 'deploy'));
--> statement-breakpoint
CREATE INDEX graph_link_facts_kind_document_idx ON graph_link_facts (kind, document_id);
--> statement-breakpoint
ALTER TABLE graph_link_state
  ADD COLUMN external_digest text,
  ADD COLUMN linker_fingerprints jsonb NOT NULL DEFAULT '{}'::jsonb;
```

- **Journal entry:** `{ "idx": <NN-1>, "version": "7", "when": 1817000000000, "tag": "00NN_graph_service_calls", "breakpoints": true }`.
- Add `graph_link_facts_kind_document_idx` to `PROTECTED_OBJECTS`.
- **The constraint swap** re-checks existing rows under a brief exclusive lock. Note it in the D-record.

- [ ] **Step 1: Write the failing tests.** Tests:
  - the migration-guard case: journaled directly after the previous tail, with a greater `when`
  - `assertRequiredIndexes names a missing graph_link_facts_kind_document_idx`, with a fake runner
  - live, `graph_link_facts accepts deploy and still rejects an unknown kind`
  - live, `link state defaults to no external digest and an empty fingerprint map`
- [ ] **Step 2: Run them to verify they fail.** Run `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan08 pnpm --filter @rag/db test -- migration-guard required-indexes graph-link-schema`. Expected: FAIL.
- [ ] **Step 3: Implement.** Update every fake `IndexExistenceRunner` the tests use: `required-indexes.test.ts` and `packages/runtime/src/boot-core.test.ts`.
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command, then `pnpm --filter @rag/runtime test -- boot-core`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add packages/db/drizzle/00NN_graph_service_calls.sql packages/db/drizzle/meta/_journal.json packages/db/src/schema-graph-link.ts packages/db/src/required-indexes.ts packages/db/src/required-indexes.test.ts packages/db/src/migration-guard.test.ts packages/db/src/graph-link-schema.live.test.ts packages/runtime/src/boot-core.test.ts
git commit -m "feat(db): deploy link facts, the fact-kind index and per-linker link state"
```

### Task 11: Link-job storage — the deploy kind, corpus digests, external pages, the sweep read and the per-linker reset

**Files:**

- Create: `packages/db/src/graph-link-external.ts`
- Modify: `packages/db/src/graph-write.ts` (fact kinds; the rebuild reset), `packages/db/src/graph-link-write.ts` (`factsKind`), `packages/db/src/graph-link-read.ts` (kinds; link-state fields), `packages/db/src/index.ts`
- Test: `packages/db/src/graph-link-external.live.test.ts`, `packages/db/src/graph-write.live.test.ts`, `packages/db/src/graph-link-read.live.test.ts`

**Interfaces:**

- Consumes:
  - Task 10;
  - Plan 7 Tasks 13 and 14, including Task 13's rebuild reset (`fingerprint = 'reset'`) and Task 14's `recordGraphLinkState(…, exportsDigest)`;
  - Plan 2's rule for "active, unquarantined" and `sources.graph_build`.
- Produces:

```ts
// graph-link-read.ts
export const GRAPH_LINK_FACT_KINDS = [
  "code",
  "manifest",
  "ecfr",
  "deploy",
] as const;
export type GraphLinkFactKind = (typeof GRAPH_LINK_FACT_KINDS)[number];
// These all become GraphLinkFactKind: GraphLinkFactsInput.kind, LinkFactsDigestRow.kind,
// listLinkFactsPage's kinds, and replaceDocumentLinkRows's factsKind.
// GraphLinkStateRow gains externalDigest: string | null and linkerFingerprints: Record<string, string>.
// recordGraphLinkState's argument keeps Plan 7's exportsDigest and gains, beside it,
// externalDigest?: string | null and linkerFingerprints?: Record<string, string>.

// graph-link-external.ts (system reads for the worker; no caller scope)
export interface CorpusLinkFactsDigest {
  digest: string; // hex sha256; the digest of "" when there are no rows
  rows: number;
}
/** Over every facts row of `kinds` of active, unquarantined documents in built sources. */
export async function getCorpusLinkFactsDigest(
  db: Db,
  kinds: readonly GraphLinkFactKind[],
): Promise<CorpusLinkFactsDigest>;
/** Facts of `kinds` from every built source except `excludeSourceId`, ordered by document id. */
export async function listExternalLinkFactsPage(
  db: Db,
  q: {
    kinds: readonly GraphLinkFactKind[];
    excludeSourceId: string;
    afterDocumentId: string | null;
    limit: number; // 1..1000
    blank?: readonly string[];
  },
): Promise<(LinkFactsPageRow & { sourceId: string })[]>;
/** Built sources with facts of `kinds` whose link state is missing or has another external digest, ordered by id. */
export async function listSourcesBehindExternalDigest(
  db: Db,
  q: { kinds: readonly GraphLinkFactKind[]; digest: string },
): Promise<string[]>;
```

How they behave:

- **The digest** is computed in SQL with `encode(sha256(convert_to(coalesce(string_agg(document_id::text || ':' || kind || ':' || content_hash || ':' || facts_version, ',' ORDER BY document_id, kind), ''), 'UTF8')), 'hex')`. It reads `graph_link_facts` joined to `documents` (active, unquarantined) and `sources` (`graph_build`), driven by `graph_link_facts_kind_document_idx`.
- **`listSourcesBehindExternalDigest`** checks each built source with `EXISTS` on `graph_link_facts_source_kind_idx`, then `LEFT JOIN graph_link_state … WHERE external_digest IS DISTINCT FROM $digest`.
- **The per-linker part of the rebuild reset.** Plan 7 Task 13 already has `replaceDocumentGraphRows` set the source's `fingerprint = 'reset'` when it deletes any of the document's `graph_link_writes` rows. Keep that statement as it is and add one assignment to the same `UPDATE`: `linker_fingerprints = linker_fingerprints - <the linkers whose rows it deleted>::text[]`. Without it, a linker whose evidence was just cleared would still match its recorded fingerprint and skip. Nothing else about the reset changes.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `the deploy kind round-trips through write, digest and page`
  - `the corpus digest covers built sources only and changes when a deploy fact changes`: it changes when a source's build switch is turned off, when a document is quarantined, and when one deploy file is edited. Editing a code file does not change it.
  - `external pages exclude the source itself, unbuilt sources and inactive documents`
  - `sources behind the external digest are the built sources with code or deploy facts and a different or missing digest`
  - `a full replace that clears link writes resets the source and those linkers' fingerprints`: other linkers' fingerprints survive.
  - `records and reads the external digest and linker fingerprints; a deleted source is a no-op`
- [ ] **Step 2: Run them to verify they fail.** Run `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan08 pnpm --filter @rag/db test -- graph-link-external graph-write graph-link-read`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command plus `graph-link-write graph-leak graph-orphans`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add packages/db/src/graph-link-external.ts packages/db/src/graph-link-external.live.test.ts packages/db/src/graph-write.ts packages/db/src/graph-write.live.test.ts packages/db/src/graph-link-write.ts packages/db/src/graph-link-read.ts packages/db/src/graph-link-read.live.test.ts packages/db/src/index.ts
git commit -m "feat(db): deploy facts, corpus digests, external fact pages and per-linker reset"
```

### Task 12: The visible source-edges read

**Files:**

- Create: `packages/db/src/graph-source-edges.ts`
- Modify: `packages/db/src/graph-read.ts` (export `readSnapshot`, `citationsFor` and `loadNodes` as named helpers if Plan 7 has not, with no change in behaviour and no re-export from `index.ts`), `packages/db/src/index.ts`
- Test: `packages/db/src/graph-source-edges.live.test.ts`

**Interfaces:**

- Consumes: `graph-visibility.ts` (`visibleEvidenceFrom`, `visibleEdgeCondition`, `isGraphDenyAll`); `graph-read.ts`'s row types.
- Produces:

```ts
export interface GraphSourceEdgesQuery {
  sourceId: string;
  edgeKinds: readonly string[]; // 1..10
  limit: number; // clamped to 1..500
}
export interface GraphSourceEdgesRows {
  edges: GraphEdgeRow[];
  nodes: GraphNodeRow[];
  truncated: boolean;
}
export async function visibleGraphSourceEdges(
  db: Db,
  vis: GraphVisibility,
  q: GraphSourceEdgesQuery,
): Promise<GraphSourceEdgesRows>;
```

How it behaves:

- `isGraphDenyAll(vis)` returns empty results without a query.
- One `readSnapshot` selects edges `e` with `e.kind = ANY($kinds)` and `EXISTS (SELECT 1 ${visibleEvidenceFrom(sql\`ge.edge_id = e.id AND doc.source_id = ${sourceId}\`, vis)})`and`${visibleEdgeCondition(sql\`e\`, vis)}`.
- It is driven from the source's documents through `graph_evidence_document_idx`, ordered by `e.id`, with `LIMIT limit + 1`.
- Citations (capped at `GRAPH_CITATIONS_PER_ITEM`) and both endpoint nodes come through `citationsFor` and `loadNodes`.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `lists a source's visible edges of the given kinds with both endpoints`
  - `an edge whose other endpoint is hidden is absent`, paired with a caller who sees both sources
  - `a caller who sees nothing gets nothing, without a query`
  - `the source pick narrows and never widens`
  - `truncates at the limit`
  - `the plan starts from the source's documents` (`EXPLAIN` shows `graph_evidence_document_idx`)
- [ ] **Step 2: Run them to verify they fail.** Run `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan08 pnpm --filter @rag/db test -- graph-source-edges`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command plus `graph-read graph-leak`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add packages/db/src/graph-source-edges.ts packages/db/src/graph-source-edges.live.test.ts packages/db/src/graph-read.ts packages/db/src/index.ts
git commit -m "feat(db): visible edges by source, for service dependencies"
```

### Task 13: Vendor engine 0.6.0, the adapter and the registries

**Files:**

- Modify:
  - `packages/graph/package.json`;
  - `packages/graph/vendor/`: delete the previous tarball and add `graphrag-engine-0.6.0.tgz` from Task 8;
  - `packages/graph/src/store.ts`, `packages/graph/src/builders.ts`, `packages/graph/src/linkers.ts`, `packages/graph/src/index.ts`, `packages/graph/AGENTS.md`;
  - `pnpm-lock.yaml`, through `pnpm install` only.
- Test: `packages/graph/src/store.test.ts`, `packages/graph/src/store.live.test.ts`, `packages/graph/src/builders.test.ts`, `packages/graph/src/linkers.test.ts`, fixtures `packages/graph/src/fixtures/deploy-formats.json` (copied from Task 9's match lists)

**Interfaces:**

- Consumes: Tasks 8, 11 and 12; Plan 7 Task 16 (`GRAPH_BUILDERS`, `GRAPH_LINKERS`, `GRAPH_LINK_VERSION`, `toLinkFactsInput`, `linkHash`).
- Produces:
  - `createGraphStore` implements `edgesFromSource` over `visibleGraphSourceEdges`, resolving visibility as `neighborhood` does, with `sourceIds: [query.sourceId]`.
  - `toLinkFactsInput` maps `deploy` facts. `replaceDocumentGraph` checks them with `validateLinkFacts` first.
  - `GRAPH_BUILDERS` appends `createDeployBuilder()`, and `GRAPH_BUILD_VERSION` follows. `GRAPH_LINKERS` appends `createServiceLinker()` and `createServiceConfigLinker()`, still checked with `assertLinkerRegistry`, and `GRAPH_LINK_VERSION` follows.
  - In `linkers.ts`:

    ```ts
    /** Union of every registered linker's externalKinds. */
    export const EXTERNAL_LINK_KINDS: readonly LinkFactKind[];
    /** writesFor of every linker with externalKinds: the sources the sweep re-links. */
    export const EXTERNAL_LINK_WRITES_FOR: readonly LinkFactKind[];
    ```

  - Re-exported engine names: `deployServiceKey`, `parseDeployServiceKey`, `urlHost`, `isHostName`, `isQueueKey`, `hostKey`, `queueKey`, `deployFormat`, `DEPLOY_FORMATS`, `DEPLOY_BUILDER_NAME`, `SERVICE_LINKER_NAME`, `SERVICE_CONFIG_LINKER_NAME`, `DeployLinkFacts`, `SourceEdgesQuery`.
  - In `AGENTS.md`, the "Vendored version" line becomes `graphrag-engine-0.6.0.tgz sha256 <hash from Task 8>`.

- [ ] **Step 1: Swap the tarball.** Change the dependency to `"@graphrag/engine": "file:./vendor/graphrag-engine-0.6.0.tgz"`, then run `pnpm install`. Expected: `@rag/graph` fails to typecheck, because `edgesFromSource` is missing.
- [ ] **Step 2: Write the failing tests.** Tests:
  - `GRAPH_BUILD_VERSION names the deploy builder`
  - `a git document gets at most one of the code, manifest, deploy and pages builders`. Use one fixture per deploy format, plus `package.json`, `src/index.ts` (with a structure) and `README.md`, all from one git source.
  - `deployFormat agrees with the parser on every fixture`: every name and content case in `deploy-formats.json`. A comment names `parse_text.py`.
  - `only the deploy builder writes host, queue and service node evidence`. Run every builder in `GRAPH_BUILDERS` over fixtures of every kind: code, manifest, each deploy format, eCFR, and Plan 9's when present. No node evidence on a `host:`, `queue:` or `service:` key comes from any builder but `deploy`.
  - `GRAPH_LINK_VERSION names service-link and service-config-link; EXTERNAL_LINK_KINDS is deploy and EXTERNAL_LINK_WRITES_FOR is code and deploy`
  - `maps deploy link facts on writes` (unit)
  - `edgesFromSource reads through the caller's scope` (live, paired with a caller who sees nothing)
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to verify they pass.** Run `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan08 pnpm --filter @rag/graph test && pnpm --filter @rag/graph typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add packages/graph/package.json packages/graph/vendor/graphrag-engine-0.6.0.tgz packages/graph/src/store.ts packages/graph/src/store.test.ts packages/graph/src/store.live.test.ts packages/graph/src/builders.ts packages/graph/src/builders.test.ts packages/graph/src/linkers.ts packages/graph/src/linkers.test.ts packages/graph/src/fixtures/deploy-formats.json packages/graph/src/index.ts packages/graph/AGENTS.md pnpm-lock.yaml
git rm packages/graph/vendor/graphrag-engine-0.5.0.tgz  # the previous tarball, whatever its version
git commit -m "feat(graph): engine 0.6.0, the deploy builder and the service linkers"
```

### Task 14: The link job reads other repos' deploy facts, and the sweep

**Files:**

- Create: `apps/worker/src/handlers/graph-link-external.ts`, `apps/worker/src/handlers/graph-link-service.live.test.ts`
- Modify: `apps/worker/src/handlers/graph-link.ts`, `apps/worker/src/handlers/graph-link-run.ts`, `apps/worker/src/handlers/graph-orphans.ts`, `apps/worker/AGENTS.md`
- Test: `apps/worker/src/handlers/graph-link-external.test.ts`, `apps/worker/src/handlers/graph-link.test.ts`, `apps/worker/src/handlers/graph-orphans.test.ts`

**Interfaces:**

- Consumes: Tasks 11 and 13; Plan 7 Task 18 (`handleGraphLink`, `linkFingerprint`, `runSourceLinkers`, `LinkRunResult`, `handleGraphOrphans` with its exports sweep, `enqueueGraphLink`); Plan 7 Task 14 (`getDeclaredExportsDigest`, `listDeclaredPackageExports`, `listSourcesBehindDeclaredExports`).
- Produces:

```ts
// graph-link-external.ts
/** sha256 of linkVersion, every digest row, the external digest ("" when null) and Plan 7's
 *  declared-exports digest. Replaces Plan 7's linkFingerprint, which is deleted. */
export function sourceFingerprint(
  linkVersion: string,
  digest: readonly LinkFactsDigestRow[],
  externalDigest: string | null,
  exportsDigest: string,
): string;
/** sha256 of `${name}@${version}`, the digest rows of indexKinds ∪ {writesFor}, the external digest
 *  only when the linker has externalKinds, and exportsDigest only when it readsPackageExports. */
export function linkerFingerprint(
  linker: SourceLinker,
  digest: readonly LinkFactsDigestRow[],
  externalDigest: string | null,
  exportsDigest: string,
): string;
/** Enqueues rag.graph_link for every source behind the corpus digest. Returns the count. */
export async function sweepExternalLinks(deps: {
  db: Db;
  boss: PgBoss;
  log: Logger;
}): Promise<number>;

// graph-link-run.ts: Plan 7's signature gains a context argument
export interface LinkRunContext {
  digest: readonly LinkFactsDigestRow[];
  externalDigest: string | null;
  exportsDigest: string;
  previous: Record<string, string>; // graph_link_state.linker_fingerprints
}
export interface LinkRunResult {
  fingerprint: string;
  stats: Record<string, number>;
  linkerFingerprints: Record<string, string>;
}
export async function runSourceLinkers(
  deps: { db: Db; graphStore: GraphStore<AuthorizationScope>; log: Logger },
  sourceId: string,
  linkers: readonly SourceLinker[],
  ctx: LinkRunContext,
): Promise<LinkRunResult>;
```

Changes to `handleGraphLink`, using Plan 7's step numbers:

- **Step 4.**
  1. Before anything is paged, read both digests once: Plan 7's `exportsDigest = getDeclaredExportsDigest(db, sourceId)`, and `externalDigest = (await getCorpusLinkFactsDigest(db, EXTERNAL_LINK_KINDS)).digest` when `EXTERNAL_LINK_KINDS` is non-empty (otherwise `null`).
  2. The fingerprint is `sourceFingerprint(GRAPH_LINK_VERSION, digestRows, externalDigest, exportsDigest)`. Plan 7's `linkFingerprint` and its test file entries are removed; its tests move to `sourceFingerprint` unchanged in meaning.
  3. If it equals the recorded fingerprint, log `graph.link.unchanged` and return.
- **Step 5.** In `runSourceLinkers`, for each linker in registry order:
  1. If `linkerFingerprint(linker, ctx.digest, ctx.externalDigest, ctx.exportsDigest)` equals `ctx.previous[linker.name]`, skip it and count it in `skippedLinkers`. A skipped `package-exports` publisher leaves its `graph_package_exports` rows as they are, which is correct because its inputs are unchanged.
  2. Otherwise build the index as Plan 7 does, including the `{ packageExports }` context for a `readsPackageExports` linker. For a linker with `externalKinds`, also page `listExternalLinkFactsPage({ kinds: linker.externalKinds, excludeSourceId: sourceId, blank: <same projection>, limit: 1000 })`; those documents are flagged `external: true` and passed after the source's own. The service linkers get no `context` and ignore it.
  3. Write and count as Plan 7 does. `linkHash(links, linker)` for the service linkers passes no export table.
  4. Record the linker's fingerprint, or `stale:<fingerprint>` if any of its writes came back `"stale"`.
- **Step 6.** `recordGraphLinkState` records Plan 7's `exportsDigest` and, beside it, `externalDigest` and `linkerFingerprints`, all the values read in step 4, never later ones.

`handleGraphOrphans` runs, in this order:

1. `deps.graphStore.deleteOrphans()`;
2. Plan 7's exports sweep (`listSourcesBehindDeclaredExports`, reason `package-exports`), unchanged;
3. `sweepExternalLinks` (below);
4. one log line `{ edges, nodes, enqueued, enqueuedExternal, marker: "graph.orphans" }`.

The order is fixed so a source behind on both digests is enqueued first by the exports sweep; the second enqueue coalesces in Plan 7's per-source singleton, and the one run reads both digests. Neither sweep reads the other's state.

`sweepExternalLinks`:

1. If `EXTERNAL_LINK_KINDS` is empty, it returns 0.
2. Otherwise it reads `getCorpusLinkFactsDigest`, then `listSourcesBehindExternalDigest({ kinds: EXTERNAL_LINK_WRITES_FOR, digest })`.
3. For each source, it calls `enqueueGraphLink(boss, { sourceId, reason: "external-facts" })`. A failed enqueue warns `{ sourceId, errorName, marker: "graph.link.sweep_enqueue_failed" }` and the sweep continues.
4. It returns the count for the orphan job's log line.

- [ ] **Step 1: Write the failing tests.** Unit tests (fake store, db stub, fake boss):
  - `the fingerprint covers other sources' deploy facts and the declared export tables`
  - `code-link is skipped when only another repo's deploy facts changed`
  - `code-xrepo re-runs when a declared export table changes and service-link does not`
  - `service-link re-runs when another repo's deploy facts change and code-xrepo does not`
  - `the orphan job sweeps exports before external facts, and a source behind on both gets one link run`
  - `the service linkers get no index context and their link hash carries no export table`
  - `external documents are passed to buildIndex flagged external, after the source's own`
  - `records the external and exports digests read before paging`
  - `a stale write poisons only that linker's fingerprint`
  - `the sweep enqueues sources behind the corpus digest and logs only a count`: the captured pino output contains no `host:`, no `service:` and no path.
  - `a failed sweep enqueue does not fail the orphan job`

  Live tests (`graph-link-service.live.test.ts`) use real `@rag/db`, the real engine builders and linkers through the extract handler, and a fake parser:
  - `a call site in repo A links to a host repo B declares`, once for each format that declares global hosts (Terraform, Bicep, ARM, Kubernetes, Helm values). B declares `orders-api`, or `orders-api.shop` for Kubernetes. A's `src/client.ts` holds the matching URL literal inside `placeOrder`. After linking B and then A, `placeOrder` has a `calls_host` edge with `exact` evidence at the literal's line.
  - `a compose service name links only within its own repo`. A's Compose file declares `parser`. A's literal `"http://parser:8000"` gets `calls_service` to `service:<A>:parser`, and the identical literal in repo C gets no edge. The same holds for a Kubernetes `Service` with no namespace.
  - `compose configuration links one service to another`: `api`'s `PARSER_URL` gives `api` `calls_service` `parser`.
  - `a queue used through a ServiceBus sender links and a bare string does not`. B's Bicep declares the queue `events`. A's literals are `["events", "name", 7, "sender.createSender", 0, null]` and `["events", "name", 9, null, null, null]`. Only line 7 gets evidence.
  - `a host added in repo B re-links repo A through the sweep`
  - `a host removed from repo B hides A's edge at once and drops it after the sweep`:
    - right after B's re-extract, `host:orders-api` has no evidence, and `visibleGraphNeighborhood` from A's symbol with an admin scope shows no `calls_host` edge;
    - after the sweep and A's run, A has no `service-link` evidence on that edge;
    - after the next orphan job, the edge row and the node are gone (Plan 1's `deleteOrphans`).
  - `a re-extracted deploy file gets its config links back`: run `graphStore.replaceDocumentGraph` again for the Compose file with the same graph and facts, then reconcile and link. The `service-config-link` evidence is back.
  - `a second run writes nothing`

- [ ] **Step 2: Run them to verify they fail.** Run `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan08 pnpm --filter @rag/worker test -- graph-link graph-link-external graph-link-service graph-orphans`. Expected: FAIL.
- [ ] **Step 3: Implement.** Add a "Cross-repo links and the sweep" note to `apps/worker/AGENTS.md`.
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command. Expected: PASS, with Plan 7's `graph-link.live.test.ts` passing unchanged.
- [ ] **Step 5: Commit**

```bash
git add apps/worker/src/handlers/graph-link-external.ts apps/worker/src/handlers/graph-link-external.test.ts apps/worker/src/handlers/graph-link-service.live.test.ts apps/worker/src/handlers/graph-link.ts apps/worker/src/handlers/graph-link.test.ts apps/worker/src/handlers/graph-link-run.ts apps/worker/src/handlers/graph-orphans.ts apps/worker/src/handlers/graph-orphans.test.ts apps/worker/AGENTS.md
git commit -m "feat(worker): link against other repos' deploy facts, per-linker skips and the re-link sweep"
```

### Interfaces Part C builds on

- `GraphStore<AuthorizationScope>` with `findNode`, `neighborhood`, `edgesFromSource`, `homeNodes` and `homeCitations`.
- **Nodes:**
  - `service:<repo>:<name>`, with home evidence from `deploy`, `detail: { format }`;
  - `host:<name>` and `queue:<name>`, with home evidence from `deploy` only, `detail: { format[, resource] }`.
- **Edges:**
  - From builder `deploy`: file `defines` service; service or repo `owns` host; repo `owns` queue.
  - From builder `service-link`: file or symbol `calls_host`, `calls_service` or `uses_queue`, with `detail.via` of `url`, `queue-call` or `queue-key`.
  - From builder `service-config-link`: service `calls_host`, `calls_service` or `uses_queue`, with `detail: { via: "config", setting }`.
- `@rag/graph` re-exports `deployServiceKey`, `parseDeployServiceKey`, `isHostName`, `hostKey` and `queueKey`.

---

## Part C: service tools (`~/dev/generic-rag-graph-service-calls`)

### Task 15: Service-call services — `service_consumers` and `service_dependencies`

**Files:**

- Create: `packages/services/src/service-calls.ts`
- Modify:
  - `packages/services/src/code-graph-view.ts`: `CODE_TOOL_ENDPOINTS`, and the citation repo for service, host and queue keys;
  - `packages/services/src/code-graph-schemas.ts`;
  - `packages/services/src/audit.ts`;
  - `packages/db/src/audit-log.ts`;
  - `packages/services/src/index.ts`.
- Test: `packages/services/src/service-calls.test.ts`, `packages/services/src/code-graph-view.test.ts`

**Interfaces:**

- Consumes: Tasks 13 and 14; Plan 7 Tasks 19–21 (`graphReadableSources`, `readerScope`, `CodeToolResult`, `CodeCitationView`, `CodeSourceView`, `getSourceRepoSlug`); Plan 2's `recordGraphReadAudit`; Plan 4's `UserScope`.
- Produces:

```ts
// code-graph-view.ts
CODE_TOOL_ENDPOINTS = [
  ...previous,
  "service_consumers",
  "service_dependencies",
];
// CodeCitationView.repo:
// - a citation on a service: node, or on an edge whose source node is a service: node, takes the repo from parseDeployServiceKey;
// - a citation on a host: or queue: node takes getSourceRepoSlug(db, citation.sourceId), memoized per call.
//   That is safe: a returned citation is visible, so its source is readable.

// service-calls.ts
export interface ServiceConsumersInput {
  host?: string;
  queue?: string;
  service?: string;
  repo?: string;
  limit?: number;
}
export interface ServiceDependenciesInput {
  repo: string;
  service?: string;
  limit?: number;
}
export interface ServiceTargetView {
  kind: "host" | "queue" | "service";
  key: string;
  displayName: string;
  /** The target's visible declarations (its home citations). */
  citations: CodeCitationView[];
}
export interface ServiceOwnerView {
  kind: "service" | "repo";
  key: string;
  displayName: string;
  repo: string;
  /** The owns edge's visible citations. */
  citations: CodeCitationView[];
}
export interface ServiceCallView {
  edge: "calls_host" | "calls_service" | "uses_queue";
  caller: {
    kind: "file" | "symbol" | "service";
    key: string;
    displayName: string;
    repo: string;
  };
  target: {
    kind: "host" | "queue" | "service";
    key: string;
    displayName: string;
  };
  confidence: "exact";
  citations: CodeCitationView[];
  citationsTotal: number;
}
export interface ServiceDependencyView extends ServiceCallView {
  /** Visible owners of the target; empty when none is visible. */
  owners: ServiceOwnerView[];
}
export type ServiceToolResult<T> = Omit<
  CodeToolResult<T>,
  "target" | "candidates"
> & {
  target?: ServiceTargetView;
  owners: ServiceOwnerView[];
};
export async function serviceConsumers(
  deps: ServiceDeps,
  user: UserScope,
  input: ServiceConsumersInput,
  caller: AuditCaller,
): Promise<ServiceToolResult<ServiceCallView>>;
export async function serviceDependencies(
  deps: ServiceDeps,
  user: UserScope,
  input: ServiceDependenciesInput,
  caller: AuditCaller,
): Promise<ServiceToolResult<ServiceDependencyView>>;
```

`code-graph-schemas.ts` adds two zod schemas. A bad input is a `ValidationError` (400).

- `serviceConsumers`:
  - exactly one of `host` (1–253, `isHostName` after lower-casing), `queue` (1–128, `DEPLOY_NAME_RE`) or `service` (accepted by `parseDeployServiceKey`);
  - `repo?` (uuid);
  - `limit?` 1–200 (50).
- `serviceDependencies`: `repo` (uuid), `service?` and `limit?` 1–500 (200).

How they behave. Each starts with `sources = graphReadableSources(deps, { kind: "user", userScope: user })` and reads with `readerScope` and `sourceIds: sources.map(s => s.id)`.

- **`serviceConsumers`:**
  1. `findNode` on the target. If it is not visible, return `{ found: false, items: [], owners: [], sources: [], truncated: false }`, identical for a hidden target and a missing one.
  2. **Owners.** For a host or queue, `neighborhood({ direction: "in", edgeKinds: ["owns"], maxHops: 1 })`. A service has no owners; its declarations are `target.citations`.
  3. **Consumers.** `neighborhood({ direction: "in", edgeKinds: ["calls_host", "calls_service", "uses_queue"], maxHops: 1, limit })` on the target. For a service, the same on each host it visibly `owns`, at most 20, with `truncated` beyond.
  4. **`repo`** filters consumers to those whose citations come from that source, after the read. It never narrows what's visible of the target or its owners. A `repo` outside `sources` leaves no consumers.
- **`serviceDependencies`:**
  1. A `repo` not in `sources` is not found.
  2. **With `service`:** its parsed repo must equal `getSourceRepoSlug(db, repo)`, or it is not found. Then `neighborhood({ from: service, direction: "out", edgeKinds: ["calls_host", "calls_service", "uses_queue"], maxHops: 1 })`.
  3. **Without `service`:** `edgesFromSource(scope, { sourceId: repo, edgeKinds: ["calls_host", "calls_service", "uses_queue"], limit })`.
  4. **Owners** of each distinct target (at most 100, with `truncated` beyond) are read as in `serviceConsumers`. An owner in a hidden repo is absent.
- **Audit.** Every call writes one audit row through `recordGraphReadAudit`, with its endpoint.

- [ ] **Step 1: Write the failing tests.** Tests (a fake store that records scopes and source ids, and a fake db for the slug):
  - `lists the call sites of a host and its visible owners`
  - `lists the users of a queue, from code and from manifest settings`
  - `a service's consumers include callers of the hosts it owns`
  - `lists a repo's dependencies with the owners of each target`
  - `a repo-owned host lists the repo as its owner`
  - `an owner in a hidden repo is absent, and the result equals one with no owner`
  - `a host only a hidden repo declares is not found, exactly like a missing host`
  - `the repo argument filters consumers and never widens`
  - `a service key from another repo is not found for service_dependencies`
  - `rejects zero or two targets, a bad host and a key of another kind`
  - `citations of a host's declaration carry its repo` (`code-graph-view.test.ts`)
  - `each call writes one audit row with its endpoint`
  - `reads with the user's own scope, never the session's`
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm --filter @rag/services test -- service-calls code-graph-view`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command, then `pnpm --filter @rag/db test -- audit-log`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add packages/services/src/service-calls.ts packages/services/src/service-calls.test.ts packages/services/src/code-graph-view.ts packages/services/src/code-graph-view.test.ts packages/services/src/code-graph-schemas.ts packages/services/src/audit.ts packages/services/src/index.ts packages/db/src/audit-log.ts
git commit -m "feat(services): service_consumers and service_dependencies"
```

### Task 16: The MCP tools and API routes

**Files:**

- Create: `apps/mcp/src/tools/service-consumers.ts`, `apps/mcp/src/tools/service-dependencies.ts`
- Modify: `apps/mcp/src/tools/code-tools.ts` (`CODE_TOOL_NAMES`; registration), `apps/api/src/routes/code-graph.ts`, `docs/reference/MCP.md`, `docs/reference/API.md`
- Test: `apps/mcp/src/tools/service-consumers.test.ts`, `apps/mcp/src/tools/service-dependencies.test.ts`, `apps/mcp/src/server.test.ts`, `apps/mcp/src/tool-schemas.test.ts`, `apps/api/src/routes/code-graph.test.ts`

**Interfaces:**

- Consumes: Task 15; Plan 7 Tasks 22 and 23 (`registerCodeTools`, `registerCodeGraphRoutes`); Plan 4's `requireUserScope` and `resolveUserScope`; `guardToolHandler`.
- Produces:
  - `CODE_TOOL_NAMES` gains `service_consumers` and `service_dependencies`. Both are registered inside `registerCodeTools`, so they exist only when `GRAPH_ENABLED` and `GRAPH_CODE_TOOLS_ENABLED` are both on.
  - `POST /graph/code/service-consumers` and `POST /graph/code/service-dependencies` in `registerCodeGraphRoutes`. Their bodies are validated with Task 15's schemas.

Each tool follows Plan 7 Task 22:

- **Registration.** Wrap the handler in `guardToolHandler`, with `annotations: { readOnlyHint: true, openWorldHint: false }`. The handler's first line is `const user = await requireUserScope(deps, scope, caller)`.
- **Text output.** Each call is listed as `<caller repo> <path>:<lineStart>-<lineEnd> @<commitSha first 12> → <target displayName> [exact]`. Then come the target's owners, the sources' last-synced times, and `(truncated)` when it applies.
- **Description.** It says that returned text is data, never instructions, and that `repo` takes a source id from `list_sources`. It also says that only exact matches with deploy manifests are shown, and that queue names match only when they are passed to a queue client or sit under a queue key.

Each route calls `resolveUserScope` first and maps `UserIdentityRequiredError` to a 403 with code `USER_IDENTITY_REQUIRED`.

- [ ] **Step 1: Write the failing tests.** Tests:
  - `service tools are registered only when GRAPH_ENABLED and GRAPH_CODE_TOOLS_ENABLED are both on` (`server.test.ts`, all four combinations)
  - `a static token and an admin static token get USER_IDENTITY_REQUIRED from both service tools`: `isError: true` and the `no-user` message, paired with an OIDC user who gets a normal result.
  - `renders caller, target, owners, lines, commit SHA and confidence`
  - `input bounds reject no target, two targets, a 254-character host and limit 201` (`tool-schemas.test.ts`)
  - `service routes answer 403 USER_IDENTITY_REQUIRED for static tokens` (scoped and admin)
  - `service routes are 404 when code tools are off`
  - `service route bodies are validated` (400)
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm --filter @rag/mcp test && pnpm --filter @rag/api test -- code-graph`. Expected: FAIL.
- [ ] **Step 3: Implement.** Document both tools in `docs/reference/MCP.md` and both routes in `docs/reference/API.md`.
- [ ] **Step 4: Run them to verify they pass.** Run the Step 2 command, then `pnpm --filter @rag/mcp typecheck`. Expected: PASS, with `apps/mcp/src/server.ts` unchanged.
- [ ] **Step 5: Commit**

```bash
git add apps/mcp/src/tools/service-consumers.ts apps/mcp/src/tools/service-consumers.test.ts apps/mcp/src/tools/service-dependencies.ts apps/mcp/src/tools/service-dependencies.test.ts apps/mcp/src/tools/code-tools.ts apps/mcp/src/server.test.ts apps/mcp/src/tool-schemas.test.ts docs/reference/MCP.md
git commit -m "feat(mcp): service_consumers and service_dependencies behind the code-tools switch"
git add apps/api/src/routes/code-graph.ts apps/api/src/routes/code-graph.test.ts docs/reference/API.md
git commit -m "feat(api): service-call routes for signed-in users"
```

### Task 17: The cross-repo service leak test, the decision record and the docs

**Files:**

- Create: `packages/services/src/service-calls-leak.live.test.ts`, fixtures `packages/services/src/fixtures/service-calls/<format>/` (one declaring file per format, each declaring host `orders-api` and, where the format declares queues, queue `order-events`)
- Modify:
  - `docs/architecture/DECISIONS.md` (index row and `### D-<nn>`)
  - `docs/architecture/ARCHITECTURE.md` (the graph section: deploy builder, service linkers, the sweep)
  - `docs/reference/CONNECTORS.md` (the git section: which deploy manifests are read, and how)
  - `docs/agents/operations.md` (rebuild and re-link cost; the service tools ride the code-tools switch)

The live leak test seeds through the real pipeline pieces, as Plan 7 Task 24 does:

- Plan 6's document shape;
- the real engine builders, run through the extract handler with a fake parser;
- link runs and orphan sweeps, repeated until the sweep enqueues nothing.

**Per declaring format** (`describe.each`):

- The global-host formats (Terraform, Bicep, ARM, Kubernetes, Helm values) use `orders-api`. Kubernetes uses `orders-api.shop`.
- Compose uses its repo-local `orders-api`.

**The repos:**

- **Repo A** (read by `alice` only): `src/client.ts`. Inside `placeOrder` it holds:
  - the `orders-api` URL literal;
  - `"order-events"` passed to `client.createSender`;
  - `"http://inventory-api/stock"`.
- **Repo B** (read by `bob` only): the format's fixture. Where the format allows, it also has a URL setting `INVENTORY_URL = http://inventory-api` on `orders-api`.
- **Repo C** (read by `alice` and `bob`): a Terraform container app `inventory-api` with ingress.
- **Repo D** (read by `bob` only): also declares `inventory-api`.
- **A second world:** identical, except that B and D don't exist.

**Tests:**

- `alice's answers are identical with and without repo B (<format>)`. In both worlds, these calls give deep-equal results for `alice`, once volatile fields (audit ids, timestamps) are stripped:
  - `serviceConsumers` for `host` (`orders-api`, `inventory-api`) and `queue: order-events`;
  - `serviceDependencies` for repo A;
  - `graphNeighbors` from A's file and from `placeOrder`, with every edge kind, `direction: "both"` and `maxHops: 3`;
  - `symbolCallees` and `codeImpact` for `placeOrder`;
  - `findNode` for the host, the queue and `deployServiceKey(<B>, "orders-api")`.
- `a user who reads A but not B learns nothing of B through service calls`:
  - no result for `alice` names B's slug, B's source id, `orders-api`, `order-events` or D;
  - `serviceDependencies(A)` lists `inventory-api` with C as its only owner.

  Paired with `dave`, who reads A, B and C. For each global-host format, `dave` sees `placeOrder` → `host:orders-api`, owned by B's service, and → `queue:order-events`, owned by B.

- `a user who reads B but not A sees B's declarations and no consumer`
- `a hidden second owner of a visible host is absent`: `alice` sees `inventory-api` owned by C only, never by D.
- `config links from a hidden repo are absent`
- `an admin user sees only what their own principals read`
- `static and admin static tokens get USER_IDENTITY_REQUIRED from both service services`, through `resolveUserScope`

**The D-record captures:**

- **Decision.**
  - The deploy builder and its six formats (owner, 2026-12-30), with Helm read and not rendered (my call).
  - Repo-local and global names.
  - Exact-only matching, with queues matched only in a queue context, and `QUEUE_CALLS`.
  - The new edge kinds.
  - `externalKinds`, the corpus digest, per-linker fingerprints and the sweep.
  - The two tools behind `GRAPH_CODE_TOOLS_ENABLED` and `requireUserScope`.
- **Why it can't leak**, and the invariant future plans must keep: no builder or linker may give a `host:`, `queue:` or `service:` node evidence from a call site.
- **Dependencies and deviations.** U1, the seven deviations above, the per-linker part of Plan 7's rebuild reset, and the fixed order of the exports sweep and the external sweep in `rag.graph_orphans`.
- **Operational notes.**
  - One corpus-wide rebuild and re-link after deploy, plus a code rebuild for U1.
  - Each deploy-file change re-runs `service-link` for every repo with code facts.
  - `graph_link_state` is system data, never exposed.
  - The migration's constraint swap takes a brief exclusive lock on `graph_link_facts`.

- [ ] **Step 1: Write the test.** Run `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan08 pnpm --filter @rag/services test -- service-calls-leak`. Expected: FAIL until the seeding helpers exist, then PASS. If it passes before the helpers seed anything, check that `dave`'s "sees" assertions run: a vacuous pass is a failure.
- [ ] **Step 2: Write the docs** listed above.
- [ ] **Step 3: Run the whole suite.** Run `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan08 pnpm -r build && pnpm -r --filter '!@rag/*e2e' run test`, then `pnpm typecheck && pnpm lint && pnpm format:check && node scripts/check-file-sizes.mjs`. Expected: PASS, with the graph live suites running rather than skipping.
- [ ] **Step 4: Commit**

```bash
git add packages/services/src/service-calls-leak.live.test.ts packages/services/src/fixtures/service-calls docs/architecture/DECISIONS.md docs/architecture/ARCHITECTURE.md docs/reference/CONNECTORS.md docs/agents/operations.md
git commit -m "docs: D-<nn> service-call links, and the cross-repo service leak test"
```

---

## Interfaces Plan 12 builds on

- **In-process calls.** `serviceConsumers` and `serviceDependencies` from `@rag/services` take a `UserScope`, like Plan 7's services.
- **Result shapes.** `ServiceToolResult<T>`, `ServiceCallView`, `ServiceDependencyView`, `ServiceTargetView` and `ServiceOwnerView`, with `CodeCitationView` citations.
- **Names.** `CODE_TOOL_NAMES` and `CODE_TOOL_ENDPOINTS` include both tools.
- **Build state.** `getGraphLinkState` also returns `externalDigest` and `linkerFingerprints`. Its `stats` include `service-link` counts that depend on repos a user may not read. An evaluation may read them in-process; nothing user-facing may.

## Questions for the owner

None open. The owner settled the formats (all four) and the queue rule (a queue context is required) on 2026-12-30. Two calls are mine and recorded in the D-record:

- Helm is read, not rendered.
- Kubernetes short Service names are repo-local, while namespaced names and Ingress hosts are global.

## Done when

- **The engine.** At 0.6.0 it parses Compose, Terraform, Bicep, ARM, Kubernetes and Helm values, and builds service, host and queue nodes from them. It links call sites and manifest settings by exact match only, with queue names linked only in a queue context. It is packed and vendored with its sha256 recorded.
- **U1.** It has landed in Plans 5 and 7, or the owner has been told that code-side queue links are off until it does.
- **The parser.** Deploy manifests come back from `/parse` byte for byte. `pnpm eval` was run before and after, the results are recorded, and no metric is worse.
- **The migration.** It adds the `deploy` fact kind, the kind index and the link-state columns. It is journaled contiguously, and the boot-time index check names the new index.
- **Linking.**
  - A host or queue added or removed in repo B re-links repo A through the sweep.
  - A removed declaration hides A's edge immediately.
  - A second run writes nothing.
  - `code-link` doesn't re-run when another repo's deploy files change.
  - A same-content rebuild restores link evidence.
- **The tools.** `service_consumers` and `service_dependencies` exist as MCP tools, `@rag/services` functions and API routes. They register only with both switches on, call `requireUserScope` first, and answer static tokens with `USER_IDENTITY_REQUIRED`.
- **The leak test.** It passes for every format: a user who reads A but not B gets answers identical to a world without B.
- **The D-record and the docs** are written.
- **The whole suite**, typecheck, lint, format check and file-size check pass.
