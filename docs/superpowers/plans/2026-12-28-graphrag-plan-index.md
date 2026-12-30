# GraphRAG: plan index

**Spec:** `docs/superpowers/specs/2026-12-28-graphrag-design.md` (approved 2026-12-28, revised after the plan review)

The design covers several subsystems that each ship on their own, so it is split into one plan per subsystem. Each plan produces working, tested software and leaves generic-rag's existing behavior unchanged unless a switch is turned on. Plan 1 is built and merged (generic-rag PR #23). Plans 2–12 are written. A plan whose dependencies are not built yet is written against those plans' Interfaces blocks, so check them against the merged code before executing it. Plan 13 needs its own design first.

| #   | Plan                                                                                                                                                                                                    | Repo(s)                   | Depends on   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ------------ |
| 1   | **Graph foundation:** engine model and store interface, graph tables, writes, orphan cleanup, permission-filtered reads with the caller's source pick, leak and volume tests                            | graphrag, generic-rag     | none         |
| 2   | **eCFR end-to-end slice:** eCFR builder, extract job and off switch, `cfr_references`, graph context in `ask` behind the per-knowledge-base switch, `graph_answer`, first per-knowledge-base evaluation | graphrag, generic-rag     | 1            |
| 3   | **Per-source access list** (D-39 extension, `source_acl` mode)                                                                                                                                          | generic-rag               | none         |
| 4   | **MCP sign-in discovery:** protected-resource metadata, 401 hint, `scp` and tenant checks, code-tool identity rule (client→consumer mapping and user grants already exist on `origin/main`)             | generic-rag               | none         |
| 5   | **`/code-structure` in the in-repo parser** and code-aware chunking                                                                                                                                     | generic-rag               | none         |
| 6   | **Git connector** with GitHub and Azure DevOps permission mirroring and refresh                                                                                                                         | generic-rag               | 3            |
| 7   | **The code path:** link job, code and manifest builders, reference resolution, code tools, graph indexes in the boot-time checks                                                                        | graphrag, generic-rag     | 2, 4, 5, 6   |
| 8   | **Service-call links** from deploy manifests                                                                                                                                                            | graphrag, generic-rag     | 7            |
| 9   | **Connector-metadata builders**                                                                                                                                                                         | graphrag, generic-rag     | 2            |
| 10  | **Prose builder, descriptions, per-ACL-group summaries** for SharePoint                                                                                                                                 | graphrag, generic-rag     | 2            |
| 11  | **Parser repo split** into `rag-parser` with its in-boundary image build                                                                                                                                | new repo, generic-rag     | 5            |
| 12  | **Full evaluation run** (spec §13), per knowledge base                                                                                                                                                  | generic-rag (`tests/e2e`) | 7–10         |
| 13  | **First-class knowledge bases** (named, switchable, with their own prompt, sources and evaluation set). Needs its own design first; the graph needs no changes because it keys everything by source.    | generic-rag               | design first |

Plans 1, 3, 4 and 5 have no dependencies on each other and can run in parallel. Plan 2 follows Plan 1 directly, so whether the graph improves answers is measured before the code path (Plans 6–8) is built.

## Plan files

| #   | File                                              |
| --- | ------------------------------------------------- |
| 1   | `2026-12-28-plan-01-graph-foundation.md` (merged) |
| 2   | `2026-12-28-plan-02-ecfr-slice.md`                |
| 3   | `2026-12-28-plan-03-source-acl.md`                |
| 4   | `2026-12-28-plan-04-mcp-signin.md`                |
| 5   | `2026-12-28-plan-05-code-structure.md`            |
| 6   | `2026-12-28-plan-06-git-connector.md`             |
| 7   | `2026-12-28-plan-07-code-path.md`                 |
| 8   | `2026-12-28-plan-08-service-calls.md`             |
| 9   | `2026-12-28-plan-09-metadata-builders.md`         |
| 10  | `2026-12-28-plan-10-prose-summaries.md`           |
| 11  | `2026-12-28-plan-11-parser-split.md`              |
| 12  | `2026-12-28-plan-12-evaluation.md`                |

## Rules shared by every plan

- **Each plan gets its own worktree and branch.** A dependent plan bases on its upstream branch until that merges, then on `origin/main`.
- **Numbers are taken at execution time:**
  - migration numbers: contiguous, renumbered on rebase if another branch landed first
  - decision-record numbers
  - `@graphrag/engine` minor versions, with the vendored tarball and sha256 updated in the same change
- **Each plan's tests use their own database,** `rag_graph_planNN`, never the shared `rag` database.
- **No attribution lines in commit messages.**

## Owner decisions made while writing Plans 2–12

- **Plan 2:**
  - Graph building is switched per source. Graph context in `ask` is switched per knowledge base. Both switches are admin-only and off by default.
  - The eCFR connector fix ships only if `pnpm eval` shows answers are no worse.
  - Gold sets are drafted by the implementer, approved by the owner's team, and kept outside every repo.
- **Plan 4:** four clients must sign in at launch: Claude Code, VS Code/Copilot, Copilot CLI and headless agents. If Azure Government lacks Entra's OAuth 2.1 profile, the fallback is a metadata proxy.
- **Plan 6:** GitHub Enterprise Managed Users first.
- **Plan 7:**
  - Cross-repo resolution goes to the symbol level, beyond the spec's "within the repo".
  - Code tools turn on only after the owner's team runs the live permission-fidelity suite and records the result in a decision record.
- **Plan 8:**
  - Deploy formats: Compose, Terraform, Bicep/ARM and Kubernetes/Helm.
  - A queue name links only through a client call or a key that names a queue.
- **Plan 9:** person, mail and SharePoint-folder nodes are left out, because their metadata is unredacted personal data.
- **Plan 10:** summaries go into `ask` and `graph_answer` context, behind their own per-knowledge-base switch.
- **Plan 11:** `rag-parser` is public, and its first release is v1.0.0.
- **Plan 12:** the recommendation bars are confirmed (quality gain ≥ 0.05 and > 2×sd, no category drop, p95 latency ≤ 1.5×, p95 tokens ≤ 2×, ≥ 10 answerable questions per category). The owner decides every switch.
