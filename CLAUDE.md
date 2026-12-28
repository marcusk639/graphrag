# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repo is

A new repository for building a complete, working **GraphRAG** system: retrieval-augmented generation over a knowledge graph built from source documents, not only over vector similarity.

## Current state

The repo has just been created. As of 2026-12-27:

- It holds no source code, manifest, build tooling or tests.
- No language, framework, graph store, vector store or LLM/embedding provider has been chosen.
- It is not yet a git repository. Run `git init` before the first commit.
- `.claude/` and `.remember/` hold Claude Code tool state, not project code.

There are no build, lint, test or run commands yet. When the project is scaffolded, replace this section with the real commands, including how to run a single test.

## Related project: `../rag-system`

`~/dev/rag-system` is the user's existing **vector-only** RAG service. Its pipeline is connectors → Python parser sidecar → chunker → embedder → Postgres + pgvector with hybrid dense/sparse search → HTTP API and MCP server, with a pg-boss worker for ingestion. It is a TypeScript pnpm monorepo on Node ≥22 with Drizzle and Vitest, and its `CLAUDE.md` documents it in detail.

How the two projects relate (standalone, a consumer of `rag-system`'s ingestion, or its successor) is **not yet decided**. Ask before you couple to it or copy from it. If you take a design decision from it, such as the provider-interface pattern, the transport-agnostic services layer or the eval harness, read that repo's `CLAUDE.md` first. Do not assume from memory.

## Decisions to make before writing code

Record each choice here, or in an ADR that this file links to, as it is made:

- **Language and runtime.** Match `rag-system` (TypeScript), or use Python for its GraphRAG ecosystem.
- **Graph store.** For example Neo4j, Apache AGE on Postgres, or an in-process graph.
- **Vector store.** Where embeddings live, and whether the graph and vector stores share one database.
- **Graph construction.** Entity and relation extraction method, entity resolution and deduplication, and whether to use community detection and summaries (Microsoft-GraphRAG style).
- **Retrieval modes.** Local (entity-neighborhood), global (community-summary), hybrid with vector search, and how the results are fused.
- **Interfaces.** HTTP API, MCP server, CLI.
- **Evaluation.** How answer quality and retrieval quality are measured against a gold set.
