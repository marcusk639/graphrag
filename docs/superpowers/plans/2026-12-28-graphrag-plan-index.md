# GraphRAG: plan index

**Spec:** `docs/superpowers/specs/2026-12-28-graphrag-design.md` (approved 2026-12-28, revised after the plan review)

The design covers several subsystems that each ship on their own, so it is split into one plan per subsystem. Each plan produces working, tested software and leaves generic-rag's existing behavior unchanged unless a switch is turned on. Write each plan when the ones it depends on are done; only Plan 1 exists so far.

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
