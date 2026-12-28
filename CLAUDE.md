# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repo is

`@graphrag/engine`: the GraphRAG engine. It holds the graph model, node-key helpers, document-graph validation and the `GraphStore<TVisibility>` interface. It has no runtime dependencies and knows nothing about databases, HTTP, labels or ACLs.

The host is `~/dev/generic-rag` (not `~/dev/rag-system`). generic-rag stores the graph in its own Postgres tables (`@rag/db`), applies its permission filters to every read, and adapts its storage to `GraphStore` in `packages/graph` (`@rag/graph`). Read generic-rag's `CLAUDE.md` and `AGENTS.md` files before changing anything there.

- Design: `docs/superpowers/specs/2026-12-28-graphrag-design.md`. Its decision log (§15) records every choice made so far.
- Plans: `docs/superpowers/plans/`, indexed by `2026-12-28-graphrag-plan-index.md`.

## Commands

- `pnpm install`
- `pnpm test`: all tests. `pnpm test -- <name>` runs one test file by name, for example `pnpm test -- keys`.
- `pnpm typecheck`: source and tests.
- `pnpm pack:vendor`: builds and packs `dist-pack/graphrag-engine-<version>.tgz`, the tarball generic-rag vendors at `packages/graph/vendor/` until an air-gapped registry is chosen.

## Rules that span both repos

- Node display names come only from the key (`displayName`), never from builder input.
- Per-document facts go on evidence (`detail`), never on a node: nodes are shared across documents and callers.
- Changing an exported type is a breaking change for `@rag/graph`. Bump the version, re-pack, and update the vendored tarball in the same change.
