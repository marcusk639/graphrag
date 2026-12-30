# Plan 9: Connector-metadata builders — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the part of spec §8's connector-metadata row that generic-rag can build without exposing unredacted connector metadata: git markdown page hierarchy, tags and links. Feed page links into `ask` and `graph_answer` graph context behind a global flag that is off by default.

**Architecture:** The engine (`~/dev/graphrag`) moves to the next free minor version (0.3.0 in this plan's text). It gains:

- a `tag` node kind and a `tagged` edge kind;
- `documentKey`, `folderKey` and `tagKey`;
- `sourceId` on `BuilderInput`;
- a `pages` builder, chosen by content: markdown text whose `externalId` is a relative page path.

The builder reads only four inputs: the stored, redacted markdown; the `externalId`; the `mimeType`; and the `sourceId`. A page writes `home` evidence on its own `document` node (Plan 2's home pattern), `contains` edges from its folder chain, `links_to` edges to the pages it links to, and `tagged` edges to its frontmatter tags. Every node key is keyed by source.

generic-rag vendors the engine, appends the builder to `GRAPH_BUILDERS`, and passes `sourceId` through `toBuilderInput`. It also adds `GRAPH_CONTEXT_LINKS`. With the flag on, Plan 2's graph-context planner follows `links_to` from retrieved pages as well as `cites` from retrieved sections. There are no new tables, migrations, jobs or tools. Plan 2's `rag.graph_reconcile` and `rag.graph_extract` build pages once the new `GRAPH_BUILD_VERSION` makes built documents stale, and every read stays in Plan 1's and Plan 2's permission-filtered reads.

**Not in this plan:**

- **Person, SharePoint and Drive folder, mail sender/recipient and mail thread nodes** (the rest of §8's metadata row). Their only inputs are connector metadata that is stored raw. `ingestOne` writes `metadata: { ...source.metadata, ...parsed.metadata }` (`packages/ingestion/src/pipeline.ts`), and only `markdown`, `tables` and `title` pass redaction. Here is what each part would need:
  - SharePoint and Drive `author` is a display name, not an email.
  - SharePoint `path` is the folder path that structural exclusion exists for ("Clients/Smith Family/2024").
  - Mail `from`, `to` and `subject` are addresses and subject lines.
  - `extra` holds thread ids, Drive parent ids and git-markdown's raw frontmatter.

  `packages/core/src/metadata-policy.ts` strips every one of these fields at every boundary as PII (`EXPOSABLE_METADATA_FIELDS`). A node key is shown to every caller who can read one of its evidence documents, so keying on them would undo that policy. The owner decided to leave them out (see "Owner decision").

- **`reply_to` edges.** No mail connector stores `In-Reply-To` or `References`, so they can't be built from stored metadata at all.
- **Links between SharePoint or Drive documents by URL.** Resolving a URL to a document needs `metadata.url`, which is raw and label-gated (`isSourceUrlExposable`). Links to external URLs and to non-page files (code) are also out. Plan 7 owns code files.
- **A tool for pages, folders and tags.** Spec §11's generic `graph_neighbors` can reach code nodes, so it must carry Plan 4's code-tool identity rule (`resolveUserScope`). It ships with Plan 7. Until then, folder and tag nodes are written, and they are readable through `@rag/graph` and `@rag/db` reads but through no tool.
- **Evaluating link context.** No §13 gold set covers documentation pages. `GRAPH_CONTEXT_LINKS` stays off until the owner has an evaluation (Plan 12, Plan 2's `eval:graph`).
- **Migrations and volume tests.** Graph `kind` columns are unconstrained text (`0034_graph_tables.sql`), and this plan adds no read shape.

**Tech Stack:** TypeScript 5.9.3, Node ≥22.12, pnpm 9.12.0, Vitest 4.1.12, Drizzle ORM 0.45, Postgres 16 (`pgvector/pgvector:pg16` locally), pg-boss 12.41.

**Spec:** `docs/superpowers/specs/2026-12-28-graphrag-design.md`, which this plan argues from:

- §4: redaction happens after parsing, and the compliance stack;
- §7: per-document facts go on evidence; keys are stable and readable;
- §8: the connector-metadata row, builder selection by content, and exact-key matching;
- §9: build flow;
- §10: visibility;
- §11: graph context in `ask`;
- §14 step 6, and its rule that each step leaves existing behavior unchanged.

Plan 2 (`docs/superpowers/plans/2026-12-28-plan-02-ecfr-slice.md`) is the contract for builders, jobs, switches and graph context. Plan index: `docs/superpowers/plans/2026-12-28-graphrag-plan-index.md`.

## Owner decision (2026-12-30)

**Person, mail and SharePoint-folder nodes are left out (PII): option (c).** The options the owner weighed were:

- **(a)** Expose the raw values as keys. This is an exception to `EXPOSABLE_METADATA_FIELDS`: readers of a document would see its author, its sender and recipients' addresses, and its SharePoint folder path in graph results.
- **(b)** Key the nodes by a keyed hash, an HMAC with a new deployment secret. This gives structure without disclosure: "other messages in this thread" and "other documents by this person" work, but no name or address is shown. An unkeyed hash of an email is reversible by guessing, so it is not an option.
- **(c)** Leave them out. The owner chose this, and it is what this plan builds.

`reply_to` also needs a connector change under any option.

## Global Constraints

- **Engine branch.** Base it on the engine branch whose tarball the generic-rag base vendors (Plan 2's `feat/engine-ecfr` today):

  ```bash
  git -C ~/dev/graphrag switch -c feat/engine-metadata feat/engine-ecfr
  ```

  The engine has no remote. Part A paths are relative to `~/dev/graphrag`. Code lives at the repo root `src/`.

- **generic-rag worktree.** Branch `feat/graph-metadata` in a new worktree `~/dev/generic-rag-graph-metadata`. It is based on `feat/graph-ecfr` (Plan 2) until that merges, and on `origin/main` after. If neither has Plan 2, stop: this plan needs it.

  ```bash
  git -C ~/dev/generic-rag-graph fetch origin
  if git -C ~/dev/generic-rag-graph merge-base --is-ancestor feat/graph-ecfr origin/main; then BASE=origin/main; else BASE=feat/graph-ecfr; fi
  git -C ~/dev/generic-rag-graph worktree add ../generic-rag-graph-metadata -b feat/graph-metadata "$BASE"
  ```

  Part B paths are relative to `~/dev/generic-rag-graph-metadata`. On the fresh worktree, run `pnpm install && pnpm -r build` before any test. Never touch `~/dev/generic-rag`; another session holds it. Don't push or open a PR without the owner.

- **Read first:**
  - the root `AGENTS.md` and `docs/agents/*.md`;
  - the `AGENTS.md` of `packages/graph`, `packages/db`, `packages/core`, `packages/services` and `apps/worker`;
  - `packages/core/src/metadata-policy.ts`.
- **Engine version.** Bump to the next free minor version at execution time (expected 0.3.0 by the index's build order: Plan 2 0.2.0, then this plan, then Plan 10 0.4.0, Plan 7 0.5.0 and Plan 8 0.6.0). Plans 2, 7, 8 and 10 also bump it. To list what is taken, run:

  ```bash
  for b in $(git -C ~/dev/graphrag for-each-ref --format='%(refname:short)' refs/heads); do echo "$b $(git -C ~/dev/graphrag show $b:package.json | grep '"version"')"; done
  ```

  Also list `packages/graph/vendor/` on the generic-rag base. This plan writes **0.3.0**; substitute the version you take everywhere. In the same change:
  - re-run `pnpm pack:vendor`;
  - replace `packages/graph/vendor/graphrag-engine-*.tgz` and the dependency path;
  - run `pnpm install`;
  - record the tarball's sha256 in `packages/graph/AGENTS.md`.

- **Migrations.** This plan adds none. If review adds one, follow these rules (`packages/db/src/migration-guard.test.ts` requires tag = idx + 1):
  - take the next number after the base branch's journal tail, with a `when` strictly greater than the tail's;
  - whichever branch merges second rebases and renumbers;
  - never use a newly added enum value in the same migration batch.
- **Test database.** Create it once:

  ```bash
  psql postgres://rag:rag@localhost:5432/postgres -c 'CREATE DATABASE rag_graph_plan09'
  ```

  Run tests with `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan09`. Live tests create and drop child databases from it. Never use the shared `rag` database.

- **Builders read redacted text only.** A graph builder may put into a key or a `detail` only text derived from the stored, redacted `markdown` or from the `externalId`. `get_document` and graph citations already return the `externalId` to every reader of the document. A builder may read `attributes` (raw `metadata.extra`) only for values that are structural and generated by the connector, as eCFR's title, part and section are. It may never use them for user content.
- **The off state is unchanged.**
  - With `GRAPH_ENABLED=false`, nothing new runs.
  - A source whose build switch is off gets no page graph.
  - With `GRAPH_CONTEXT_LINKS=false`, the default, `ask` and `graph_answer` plan exactly as in Plan 2.
  - The one visible effect of shipping is that `GRAPH_BUILD_VERSION` changes, so the next reconcile re-extracts every document of each built source once.
- **Carried over from Plans 1 and 2:**
  - an 800-line hard cap per file;
  - colocated tests, with `*.live.test.ts` for tests that touch the database, skipped without `TEST_DATABASE_URL`;
  - every "can see" assertion paired with an identity that sees nothing;
  - a forbidden item indistinguishable from a missing one;
  - pino, never `console.*`; log ids, counts and error names only, never document content or node keys;
  - no edits to lint or format configs; don't edit `.env`; `env.example` is documentation, and if a hook blocks the edit, stop and tell the owner;
  - Database access goes only through `@rag/db`, and `@rag/db` must not import `@graphrag/engine`;
  - `ask` changes need `pnpm eval` before they ship.
- **Commits.** Conventional format with scopes (`feat(graph):` and so on), with files staged by name. No attribution lines in commit messages.

## Settled here (spec §16 and gaps, my calls)

- **Keys.** All are keyed by source, because §8's cross-source exact keys are only emails, package names, CFR sections and routes. Two repos with a `README.md` get two nodes.
  - `documentKey(sourceId, externalId)` → `document:<sourceId>:<externalId>`. This is the one key for a node that stands for a whole document. A later builder that needs one uses it.
  - `folderKey(sourceId, path)` → `folder:<sourceId>:<dir>`.
  - `tagKey(sourceId, tag)` → `tag:<sourceId>#<normalized>`. It uses `termKey`'s normalization (Plan 2).
- **New kinds.** Node kind `tag` (prefix `tag`) and edge kind `tagged`, each appended at the end of its list. The existing `document`, `folder`, `contains` and `links_to` are reused.
- **Which documents are pages.** A document is a page when both of these hold:
  - its `mimeType` is `text/markdown` or `text/x-markdown` (case-insensitive, parameters ignored);
  - its `externalId` is a relative POSIX page path (`isPagePath`). This covers `git-markdown` and Plan 6's `git` connector (`externalId` is the repo-relative path). It excludes mail attachments (`<msgId>/<attId>`), SharePoint (`<driveId>:<itemId>`) and Drive file ids.
- **Links.** The builder reads inline links and reference definitions in the redacted text. It skips images, fenced code, inline code spans and the frontmatter block. A target counts only when it resolves, inside the source, to a page path, so external URLs, anchors, directories and non-page files are skipped. Self-links are dropped. Each link gets one edge per target, plus one evidence row per occurrence. Confidence is `exact`.
- **Tags.** The builder reads only the `tags:` key of a frontmatter block that opens on line 1. Flow, block and comma-separated scalar forms are accepted. At most 50 tags per page are kept, and a tag over 100 characters is dropped.
- **Redaction tokens.** A link target or tag that holds a `[REDACTED-<ID>]` token is dropped: a key built from a token would join unrelated documents. The engine stays ignorant of the token format, because the host passes `isRedacted`.
- **Builder.** `pages`, version 1.
- **The context flag.** `GRAPH_CONTEXT_LINKS`, a boolean, default `false`. It lives in Plan 2's `graph-env.ts`.
- **Decision record number.** Use the next free `D-<nn>` at execution time (expected D-51 by the index's build order). This plan calls it **D-51** and renumbers on rebase.

## Deviations from the spec text (flagged for the owner)

1. **§8's metadata row is built for git markdown only.** SharePoint, Drive and mail are left out, by the owner's decision above.
2. **Input is the redacted text and the `externalId`, not `DocumentMetadata`.** §8 names `DocumentMetadata` and its `extra` as input. Tags come from frontmatter in the stored, redacted markdown, not from git-markdown's `extra`, which holds the same frontmatter unredacted.
3. **Link context has its own global flag.** §11 makes the per-knowledge-base switch the only control. But knowledge bases already switched on were judged on eCFR evidence, and §14 says each step leaves existing behavior unchanged. So `links_to` joins graph context only with `GRAPH_CONTEXT_LINKS=true`.

## Review Focus

1. **A link target or tag holds a redaction token** (`[x](docs/[REDACTED-SSN].md)`, `tags: ["[REDACTED-SSN]"]`). It must make no node. Otherwise every page with a redacted link joins one node. Tests: Task 3, `drops link targets and tags that hold a redaction token`; Task 5, `containsRedactionToken matches every mask the identifier pack writes`.
2. **A document carries raw connector metadata** (an author, a sender, a client folder path, a frontmatter value). None of it may reach a key or a `detail`. Tests: Task 3, `the graph depends only on sourceId, externalId, mimeType and markdown`; Task 6, `no key or citation carries raw connector metadata`.
3. **Two sources hold the same path** (`README.md` in two repos). They must be two nodes, and a caller of one must see nothing of the other. Test: Task 6, `the same path in two sources gives two nodes, and a caller of one sees nothing of the other`.
4. **A page links to a page the caller can't read.** The link's target key shows, because it comes from text the caller can read. But there must be no home citation and no added passage. Test: Task 6, `a linked page the caller cannot read shows no home citation and adds no passage`.
5. **A markdown document that isn't a page** (a mail attachment, a SharePoint item, `/abs.md`, `../up.md`). The builder must not apply. Test: Task 3, `applies only to markdown with a relative page path`.
6. **Links that leave the source root,** external URLs, anchors, images, code fences and self-links. They must produce nothing. Tests: Task 2, `resolves page links relative to the page and the source root` and `finds inline and reference links with their lines`; Task 3, `writes one links_to edge per target with evidence per occurrence, and drops self-links`.
7. **`GRAPH_CONTEXT_LINKS` is off.** The planner must get exactly Plan 2's eCFR kinds. Test: Task 7, `with GRAPH_CONTEXT_LINKS off the planner gets only the eCFR kinds`.
8. **A folder holds pages with different access lists.** Each caller sees only the citations of pages they can read. Test: Task 6, `a shared folder shows each caller only the citations of pages they can read`.

---

## Part A: the engine (`~/dev/graphrag`)

### Task 1: Tag nodes, document, folder and tag keys, and `sourceId` on builder input (engine 0.3.0)

**Files:**

- Modify: `src/model.ts`, `src/keys.ts`, `src/builder.ts`, `src/version.ts`, `package.json`
- Test: `src/keys.test.ts`; update the `BuilderInput` literals in `src/builder.test.ts`, `src/ecfr/builder.test.ts` and `src/context.test.ts`

**Interfaces:**

- Consumes: Plan 2 (`termKey` and its normalization, `BuilderInput`, `NODE_KINDS` with `cfr_part`).
- Produces:
  - `NODE_KINDS` gains `"tag"`, appended at the end. `PREFIX.tag = "tag"`.
  - `EDGE_KINDS` gains `"tagged"`, appended at the end.
  - `documentKey(sourceId: string, externalId: string): string` → `document:<sourceId>:<externalId>`
  - `folderKey(sourceId: string, path: string): string` → `folder:<sourceId>:<path>`
  - `tagKey(sourceId: string, tag: string): string` → `tag:<sourceId>#<normalized>`. Normalization is `termKey`'s; factor it into one private helper used by both. `RangeError` when the result is empty.
  - `BuilderInput.sourceId: string`, which is required. `attributes` gains this doc comment: "The connector's raw `metadata.extra`. It never passed redaction: use it only for structural, connector-generated values (eCFR's title, part and section), never in a key or `detail` for user content."
  - `ENGINE_VERSION = "0.3.0"`, and `package.json` `"version": "0.3.0"`.

Every part goes through the existing `part()` checks: not empty, no control characters, at most 2048 characters in total.

- [ ] **Step 0: Record the baseline.** On `feat/engine-metadata`, run `pnpm test && pnpm typecheck` before any change. Note any test that already fails in this task's commit message.
- [ ] **Step 1: Write the failing tests** in `src/keys.test.ts`

```ts
const S = "9f1c2d3e-0000-4000-8000-000000000001";
it("builds document, folder and tag keys scoped to a source", () => {
  expect(documentKey(S, "docs/ops/deploy.md")).toBe(
    `document:${S}:docs/ops/deploy.md`,
  );
  expect(folderKey(S, "docs/ops")).toBe(`folder:${S}:docs/ops`);
  expect(tagKey(S, '  "On-Call" ')).toBe(`tag:${S}#on-call`);
  expect(tagKey(S, "Release  Train")).toBe(`tag:${S}#release train`);
  expect(displayName({ kind: "tag", key: tagKey(S, "deploy") })).toBe(
    `${S}#deploy`,
  );
  expect(isKeyOfKind("tag", tagKey(S, "deploy"))).toBe(true);
  expect(() => tagKey(S, ' "" ')).toThrow(RangeError);
  expect(() => folderKey(S, "")).toThrow(RangeError);
  expect(() => documentKey("", "a.md")).toThrow(RangeError);
});
it("termKey normalization is unchanged", () => {
  expect(termKey("cfr:38:3", '  "Veteran"  ')).toBe("term:cfr:38:3#veteran");
});
```

- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- keys`. Expected: FAIL (`documentKey` is not exported).
- [ ] **Step 3: Implement** the kinds, the three key functions, the shared normalizer, `BuilderInput.sourceId` and its comment, and the version bump. Add `sourceId` to every `BuilderInput` literal in the existing tests.
- [ ] **Step 4: Run them to verify they pass.** Run `pnpm test && pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add src/model.ts src/keys.ts src/keys.test.ts src/builder.ts src/builder.test.ts src/ecfr/builder.test.ts src/context.test.ts src/version.ts package.json
git commit -m "feat: tag nodes, document, folder and tag keys, sourceId on builder input (engine 0.3.0)"
```

### Task 2: Page paths, markdown links and frontmatter tags

**Files:**

- Create: `src/pages/markdown.ts`
- Test: `src/pages/markdown.test.ts`

**Interfaces:**

- Produces:

````ts
export const PAGE_EXTENSIONS = [".md", ".markdown", ".mdx"] as const;
export const MAX_PAGE_PATH_LENGTH = 1024;
export const MAX_TAGS_PER_PAGE = 50;
export const MAX_TAG_LENGTH = 100;
/** A relative POSIX path to a page: no leading "/", no "\", no control characters, no empty, "." or ".."
 *  segments, at most 1024 characters, and a last segment that ends in a page extension (any case) and is
 *  longer than it. */
export function isPagePath(path: string): boolean;
export interface MarkdownLink {
  /** The target as written, untrimmed of fragment and query. */
  target: string;
  /** 1-based line in `markdown`. */
  line: number;
  /** The target as written, at most 200 characters. */
  written: string;
}
/** Inline links `[text](target "title")` and reference definitions `[id]: target`, in document order.
 *  Skips images (`![…](…)`), inline code spans, fenced code (``` and ~~~) and a frontmatter block. */
export function findMarkdownLinks(markdown: string): MarkdownLink[];
/** The page path `target` names, resolved from the page at `fromPath`, or null. */
export function resolvePageLink(
  fromPath: string,
  target: string,
): string | null;
export interface FrontmatterTag {
  tag: string;
  line: number;
}
/** The `tags:` values of a frontmatter block that opens with `---` on line 1 and closes with `---` or
 *  `...` before line 200. Flow (`[a, "b"]`), block (`- a` lines) and comma-separated scalar forms;
 *  one pair of surrounding quotes stripped; empty values and values over MAX_TAG_LENGTH dropped;
 *  the first MAX_TAGS_PER_PAGE kept. */
export function readFrontmatterTags(markdown: string): FrontmatterTag[];
````

`resolvePageLink` works in seven steps:

1. Trim, and strip a surrounding `<…>`.
2. Return null when the target is empty, starts with `#` or `//`, or has a URI scheme (`^[A-Za-z][A-Za-z0-9+.-]*:`).
3. Drop `#…` and `?…`.
4. Percent-decode it. A malformed encoding gives null.
5. A leading `/` resolves from the source root. Anything else resolves from `fromPath`'s directory.
6. Drop empty and `.` segments. A `..` pops one segment; popping past the root gives null.
7. Return the joined path when `isPagePath` accepts it, else null.

- [ ] **Step 1: Write the failing tests**

````ts
const PAGE = [
  "---", // 1
  'tags: [deploy, "On Call"]', // 2
  "---", // 3
  "# Deploy", // 4
  'See [setup](./setup.md#prereqs) and [API](../api/README.md "API").', // 5
  "![diagram](./diagram.md)", // 6
  "```", // 7
  "[not a link](./code.md)", // 8
  "```", // 9
  "Run `[x](./inline.md)` first.", // 10
  "[rollback]: ../runbooks/rollback.md", // 11
].join("\n");

it("finds inline and reference links with their lines", () => {
  expect(findMarkdownLinks(PAGE).map((l) => [l.target, l.line])).toEqual([
    ["./setup.md#prereqs", 5],
    ["../api/README.md", 5],
    ["../runbooks/rollback.md", 11],
  ]);
});
it("resolves page links relative to the page and the source root", () => {
  const from = "docs/ops/deploy.md";
  expect(resolvePageLink(from, "./setup.md#prereqs")).toBe("docs/ops/setup.md");
  expect(resolvePageLink(from, "../api/README.md")).toBe("docs/api/README.md");
  expect(resolvePageLink(from, "/README.md")).toBe("README.md");
  expect(resolvePageLink(from, "setup%20guide.md")).toBe(
    "docs/ops/setup guide.md",
  );
  expect(resolvePageLink(from, "<./a b.md>")).toBe("docs/ops/a b.md");
  for (const t of [
    "../../../x.md",
    "https://example.com/a.md",
    "//host/a.md",
    "mailto:a@b.c",
    "#prereqs",
    "./image.png",
    "./dir/",
    "",
    "%E0%A4%A.md",
  ])
    expect(resolvePageLink(from, t)).toBeNull();
});
it("reads tags from frontmatter in flow, block and scalar form", () => {
  expect(readFrontmatterTags(PAGE)).toEqual([
    { tag: "deploy", line: 2 },
    { tag: "On Call", line: 2 },
  ]);
  expect(
    readFrontmatterTags(
      "---\ntitle: x\ntags:\n  - deploy\n  - 'rollback'\n---\n",
    ),
  ).toEqual([
    { tag: "deploy", line: 4 },
    { tag: "rollback", line: 5 },
  ]);
  expect(
    readFrontmatterTags("---\ntags: deploy, rollback\n---\n").map((t) => t.tag),
  ).toEqual(["deploy", "rollback"]);
});
it("finds no tags without a closed frontmatter block on line 1", () => {
  expect(readFrontmatterTags("# Title\n---\ntags: [a]\n---\n")).toEqual([]);
  expect(readFrontmatterTags("---\ntags: [a]\n")).toEqual([]);
});
it("caps tags at 50 and drops tags over 100 characters", () => {
  const many = Array.from({ length: 60 }, (_, i) => `t${i}`).join(", ");
  expect(readFrontmatterTags(`---\ntags: [${many}]\n---`)).toHaveLength(50);
  expect(
    readFrontmatterTags(`---\ntags: [${"x".repeat(101)}, ok]\n---`).map(
      (t) => t.tag,
    ),
  ).toEqual(["ok"]);
});
it("isPagePath accepts relative markdown paths only", () => {
  for (const p of ["README.md", "docs/a b.MDX", "x/y.markdown"])
    expect(isPagePath(p)).toBe(true);
  for (const p of [
    "/a.md",
    "../a.md",
    "a/./b.md",
    "a//b.md",
    "a\\b.md",
    "a.txt",
    ".md",
    "18c2f0a/ANGjdJ8",
    "b!3x:01ABC",
    "a\u0000.md",
    "a/" + "x".repeat(1024) + ".md",
  ])
    expect(isPagePath(p)).toBe(false);
});
````

- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- pages/markdown`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement `src/pages/markdown.ts`.** Scan line by line. Blank out inline code spans before you match links. No dependencies: the engine has none at runtime.
- [ ] **Step 4: Run them to verify they pass.** Run `pnpm test -- pages/markdown`. Expected: PASS, 6 tests.
- [ ] **Step 5: Commit**

```bash
git add src/pages/markdown.ts src/pages/markdown.test.ts
git commit -m "feat: page paths, markdown links and frontmatter tags"
```

### Task 3: The pages builder

**Files:**

- Create: `src/pages/builder.ts`
- Modify: `src/index.ts`. It exports `createPagesBuilder`, `readPageIdentity`, `PagesBuilderOptions`, `PAGES_BUILDER_NAME`, `PAGES_BUILDER_VERSION` and everything in `src/pages/markdown.ts`.
- Test: `src/pages/builder.test.ts`

**Interfaces:**

- Consumes: Tasks 1 and 2, and Plan 2 (`GraphBuilder`, `BuilderInput`, `EvidenceSpec.home`, `validateDocumentGraph`).
- Produces:

```ts
export const PAGES_BUILDER_NAME = "pages";
export const PAGES_BUILDER_VERSION = 1;
export interface PagesBuilderOptions {
  /** True when a value holds one of the host's redaction tokens. Such link targets and tags are dropped. */
  isRedacted(value: string): boolean;
}
/** `{ sourceId, path: externalId }` when mimeType is text/markdown or text/x-markdown (any case,
 *  parameters ignored) and isPagePath(externalId); else null. */
export function readPageIdentity(
  input: BuilderInput,
): { sourceId: string; path: string } | null;
export function createPagesBuilder(options: PagesBuilderOptions): GraphBuilder;
```

`appliesTo` is `readPageIdentity(input) !== null`. For page `p` in source `s`, `build` writes the following. Every evidence row carries `builder: "pages"` and `builderVersion: 1`:

- **The page.** A `document` node `documentKey(s, p)`, with evidence `home: true`, location `{ lineStart: 1 }` and confidence `exact`.
- **The folder chain.** Each ancestor directory `d` of `p`, outermost first, gets a `folder` node `folderKey(s, d)` with evidence `home: false` and location `{}`. Each directory gets a `contains` edge from its parent folder. The innermost folder gets a `contains` edge to the page. Each edge has one evidence row with location `{}`. A page at the root has no folder.
- **Links.** For each `L` of `findMarkdownLinks(markdown)`, compute `t = resolvePageLink(p, L.target)`. Skip `L` when `t` is null, when `t === p`, or when `options.isRedacted(L.target)`. Otherwise write:
  - a `document` node `documentKey(s, t)` with evidence `home: false` at `{ lineStart: L.line }`;
  - one `links_to` edge `p → t`, with one evidence row per occurrence: `{ lineStart: L.line }`, confidence `exact`, `detail: { written: L.written }`.
- **Tags.** For each `T` of `readFrontmatterTags(markdown)` where `options.isRedacted(T.tag)` is false and `tagKey` does not throw, write:
  - a `tag` node `tagKey(s, T.tag)` with evidence `home: false` at `{ lineStart: T.line }`;
  - one `tagged` edge `p → tag`, with evidence `{ lineStart: T.line }`, confidence `exact`, `detail: { written: T.tag }`.

The builder never reads `title` or `attributes`.

- [ ] **Step 1: Write the failing tests.** Use a fixture page `docs/ops/deploy.md` in source `S`, with the Task 2 `PAGE` text plus a self-link `[here](./deploy.md)` and a second link to `./setup.md` on line 12. Also build an `isRedacted` that matches `[REDACTED-`. Tests:
  - `applies only to markdown with a relative page path`:
    - applies to `text/markdown; charset=utf-8` with `docs/ops/deploy.md`;
    - does not apply to `text/plain` with `a.md`, to `text/markdown` with `b!3x:01ABC`, `18c2f0a/ANGjdJ8`, `/abs.md` or `../up.md`, or to `text/markdown` with a CFR-shaped `externalId` and no page path.
  - `writes the page's home evidence and its folder chain`:
    - nodes `documentKey(S,"docs/ops/deploy.md")` (with `home: true`), `folderKey(S,"docs")` and `folderKey(S,"docs/ops")`;
    - edges `contains` `docs → docs/ops` and `docs/ops → page`.
  - `a root-level page has no folder`.
  - `writes one links_to edge per target with evidence per occurrence, and drops self-links`:
    - one edge to `docs/ops/setup.md`, with evidence at lines 5 and 12;
    - edges to `docs/api/README.md` and `docs/runbooks/rollback.md`;
    - none to `deploy.md`, `diagram.md`, `code.md` or `inline.md`.
  - `a linked page gets non-home evidence from the linking page`.
  - `writes tags from frontmatter, scoped to the source`: `tagKey(S,"deploy")` and `tagKey(S,"on call")`, with `tagged` edges at line 2.
  - `drops link targets and tags that hold a redaction token`: a line `[x](./[REDACTED-SSN].md)` and `tags: ["[REDACTED-SSN]", ok]` give no node containing `redacted`, and keep `ok`.
  - `the graph depends only on sourceId, externalId, mimeType and markdown`:
    - building with `title: "Smith Family 2024"` and `attributes: { author: "Pat Example", path: "Clients/Smith", tags: "secret-client" }` deep-equals building with `title: "x"` and `attributes: {}`;
    - `JSON.stringify(graph)` contains none of `Smith`, `Pat Example` or `secret-client`.
  - `the graph passes validateDocumentGraph`.
  - `runBuilders runs the pages and eCFR builders together without conflict`: run `[createEcfrBuilder(), createPagesBuilder(opts)]` over the page fixture. Only `pages` is listed as having run.
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm test -- pages/builder`. Expected: FAIL.
- [ ] **Step 3: Implement `src/pages/builder.ts`.** Collect nodes and edges in maps keyed by kind and key, so each is listed once. Export from `src/index.ts`.
- [ ] **Step 4: Run them to verify they pass, then pack.**
  1. Run `pnpm test && pnpm typecheck && pnpm pack:vendor`. Expected: PASS, and `dist-pack/graphrag-engine-0.3.0.tgz` exists.
  2. Run `tar -tzf dist-pack/graphrag-engine-0.3.0.tgz | grep pages/builder.js`. Expected: `package/dist/pages/builder.js`.
  3. Run `shasum -a 256 dist-pack/graphrag-engine-0.3.0.tgz` and keep the output for Task 5.
- [ ] **Step 5: Commit**

```bash
git add src/pages/builder.ts src/pages/builder.test.ts src/index.ts
git commit -m "feat: pages builder for markdown hierarchy, links and tags"
```

---

## Part B: generic-rag (`~/dev/generic-rag-graph-metadata`)

### Task 4: Confirm frontmatter and links reach `documents.markdown`

Tags and links are read from the stored text, which is the parser's output. Check that output before you build on it.

**Files:** none

- [ ] **Step 1: Parse a fixture through the local parser.** With `pnpm docker:up` running (the parser listens on `127.0.0.1:8000`, with no token by default), run:

```bash
printf -- '---\ntags: [deploy]\n---\n# Deploy\nSee [setup](./setup.md).\n' > /tmp/plan09-page.md
curl -s -F file=@/tmp/plan09-page.md -F filename=docs/ops/deploy.md -F mime_type=text/markdown \
  http://127.0.0.1:8000/parse | node -e 'process.stdin.on("data",d=>console.log(JSON.parse(d).markdown))'
```

Expected: the output starts with `---`, then `tags: [deploy]`, and still holds `[setup](./setup.md)`.

- [ ] **Step 2: Record the result.** If the frontmatter is gone, the parser strips it, and the builder will never find tags. Say so in the Task 5 commit body and in D-51 (Task 8), and carry on: hierarchy and links don't depend on it. If the links are gone too, stop and report to the owner, because link context would have nothing to follow.

### Task 5: Vendor engine 0.3.0 and register the pages builder

**Files:**

- Modify:
  - `packages/graph/package.json`
  - `packages/graph/vendor/`: delete the base's `graphrag-engine-<base>.tgz` and add `graphrag-engine-0.3.0.tgz` from Task 3
  - `packages/graph/src/builders.ts`, `packages/graph/src/builder-input.ts`, `packages/graph/src/index.ts`
  - `packages/graph/AGENTS.md`: the "Vendored version" line
  - `pnpm-lock.yaml`, through `pnpm install` only
- Test: `packages/graph/src/builders.test.ts`, `apps/worker/src/handlers/graph-extract.test.ts`

**Interfaces:**

- Consumes:
  - Task 3: `createPagesBuilder`, `PAGES_BUILDER_NAME`.
  - Task 1: `BuilderInput.sourceId`, `documentKey`, `folderKey`, `tagKey`.
  - Plan 2: `GRAPH_BUILDERS`, `GRAPH_BUILD_VERSION`, `toBuilderInput(doc: GraphBuildDocument)`, `handleGraphExtract`.
- Produces:
  - `containsRedactionToken(value: string): boolean`, in `builders.ts`. It tests `/\[REDACTED-[^\]\s]+\]/`, which is the token `redactText` writes (`packages/core/src/content-safety.ts`: the `MASK` values and `[REDACTED-<ID>]`).
  - `GRAPH_BUILDERS` gains `createPagesBuilder({ isRedacted: containsRedactionToken })`, appended after the builders already registered.
  - `toBuilderInput(doc).sourceId === doc.sourceId`.
  - Re-exports from `@rag/graph`: `createPagesBuilder`, `documentKey`, `folderKey`, `tagKey`, `containsRedactionToken`, and the types `NodeKind` and `EdgeKind`.

- [ ] **Step 1: Swap the tarball.**
  1. Set `"@graphrag/engine": "file:./vendor/graphrag-engine-0.3.0.tgz"` and run `pnpm install`.
  2. Expected: `@rag/graph` fails to typecheck, because `sourceId` is missing in `toBuilderInput`.
- [ ] **Step 2: Write the failing tests.**
  - In `builders.test.ts`:
    - `GRAPH_BUILD_VERSION names the engine, the eCFR and the pages builders`: `0.3.0+ecfr@1+pages@1`. This replaces Plan 2's `0.2.0+ecfr@1` case. If other plans' builders are already registered, the expected string lists them too, sorted by name.
    - `toBuilderInput passes the source id`.
    - `containsRedactionToken matches every mask the identifier pack writes`:
      - true for `[REDACTED-SSN]`, `[REDACTED-EIN]`, `[REDACTED-ROUTING]`, `[REDACTED-CARD]`, `[REDACTED-ACCT]` and `docs/[REDACTED-NPI-ID].md`;
      - false for `docs/[slug].md`, `REDACTED-SSN` and `[redacted]`.
  - In `graph-extract.test.ts`, `builds a markdown page through the pages builder and records done with the build version`:
    - input: a `GraphBuildDocument` with `mimeType: "text/markdown"`, `externalId: "docs/ops/deploy.md"` and markdown linking `./setup.md`, with its source's build switch on;
    - the fake store receives a graph with `documentKey(sourceId, "docs/ops/deploy.md")` and `documentKey(sourceId, "docs/ops/setup.md")`, and the build `{ contentHash, engineVersion: GRAPH_BUILD_VERSION }`.
- [ ] **Step 3: Run them to verify they fail.** Run `pnpm --filter @rag/graph test -- builders && pnpm --filter @rag/worker test -- graph-extract`. Expected: FAIL.
- [ ] **Step 4: Implement.** Add `sourceId` in `builder-input.ts`, the builder, the helper and the re-exports. In `AGENTS.md`, set the line `Vendored version: graphrag-engine-0.3.0.tgz sha256 <hash from Task 3>`.
- [ ] **Step 5: Run them to verify they pass.** Run the Step 3 command, then `pnpm --filter @rag/graph typecheck && pnpm --filter @rag/worker typecheck`. Expected: PASS.
- [ ] **Step 6: Commit**

```bash
git add packages/graph/package.json packages/graph/vendor/graphrag-engine-0.3.0.tgz packages/graph/src/builders.ts packages/graph/src/builders.test.ts packages/graph/src/builder-input.ts packages/graph/src/index.ts packages/graph/AGENTS.md apps/worker/src/handlers/graph-extract.test.ts pnpm-lock.yaml
git rm packages/graph/vendor/graphrag-engine-<base>.tgz
git commit -m "feat(graph): engine 0.3.0 and the pages builder"
```

### Task 6: Page graph leak test (release blocker)

**Files:**

- Test: `packages/graph/src/pages.live.test.ts`

**Interfaces:**

- Consumes:
  - Task 5: `GRAPH_BUILDERS`, `GRAPH_BUILD_VERSION`, `toBuilderInput`, and the key functions.
  - Plan 2:
    - `getGraphBuildDocument`;
    - `createGraphStore`, including `homeNodes` and `homeCitations`;
    - `planGraphContext`;
    - `resolveGraphVisibility`;
    - `visibleGraphContextChunks`.
  - `@rag/db`: `upsertDocument`, `replaceChunks`, `replaceDocumentAcl`, `deleteDocumentByExternalId`, `createSource`, `createLabel`, `appendPolicyVersion`, `applyMigrations`, `createDb`.

**Setup.**

- Create the test's own database, label and policy as `packages/graph/src/store.live.test.ts` does.
- Create sources `S1` and `S2` of kind `git-markdown`.
- In `S1`, create three documents with `mimeType: "text/markdown"`:
  - `A`, `docs/ops/deploy.md`: it links to `./setup.md` and `/README.md`, and has `tags: [deploy]`;
  - `B`, `docs/ops/setup.md`;
  - `R1`, `README.md`.
- In `S2`, create `R2`, `README.md`.
- Give `A` raw metadata: `{ author: "Pat Example", path: "Clients/Smith", from: "pat@example.com", extra: { tags: ["secret-client"] } }`.
- Give `B` a document ACL readable by `user:U1` only, with `replaceDocumentAcl` as `packages/db/src/graph-leak.live.test.ts` does. Every other document is readable by both users.
- Give each document one chunk with `replaceChunks`, seeded as Plan 2's `graph-context-chunks.live.test.ts` does.
- Build each document for real: `getGraphBuildDocument`, then `runBuilders(GRAPH_BUILDERS, toBuilderInput(doc))`, then `store.replaceDocumentGraph(id, run.graph, { contentHash: doc.contentHash, engineVersion: GRAPH_BUILD_VERSION })`.

**Callers.**

| Caller | Scope                                                         |
| ------ | ------------------------------------------------------------- |
| `u1`   | `{ enforcedSourceIds: [S1], aclPrincipals: ["user:U1"] }`     |
| `u2`   | `{ enforcedSourceIds: [S1], aclPrincipals: ["user:U2"] }`     |
| `s2`   | `{ enforcedSourceIds: [S2], aclPrincipals: ["user:U1"] }`     |
| `both` | `{ enforcedSourceIds: [S1, S2], aclPrincipals: ["user:U1"] }` |
| `none` | `DENY_ALL_SCOPE`                                              |
| admin  | `ADMIN_SCOPE`                                                 |

Every test below pairs a caller who sees with `none` or with a caller of the other source, and "hidden" means exactly the result a missing key gives.

- [ ] **Step 1: Write the tests**
  - `a page's folder, tag and link nodes are visible only through documents the caller can read`:
    - for `u1`, `findNode` returns A's page node, `folder:S1:docs`, `folder:S1:docs/ops`, `tag:S1#deploy`, and the `links_to` edge from A to B in `neighborhood(A, out, ["links_to"])`;
    - for `none`, every one of those is `null` or empty.
  - `a linked page the caller cannot read shows no home citation and adds no passage`:
    - for `u2`, `findNode(B)` returns B's node with A's citations only, all `home: false`; `homeCitations([B.id])` is empty; `visibleGraphContextChunks` for `[B]` is empty; and `planGraphContext(store, u2, { documentIds: [A], edgeKinds: ["links_to"], direction: "out", startKinds: ["document"], maxDocuments: 3 })` has no item for B;
    - for `u1`, the same calls return B's home citation, B's chunk and a plan item for B.
  - `a shared folder shows each caller only the citations of pages they can read`: `folder:S1:docs/ops` has `evidenceTotal` 2 for `u1` and 1 for `u2`, and `u2`'s citations name A only.
  - `the same path in two sources gives two nodes, and a caller of one sees nothing of the other`:
    - `documentKey(S1,"README.md")` and `documentKey(S2,"README.md")` are different nodes;
    - `s2` gets `null` for S1's key, and `u1` gets `null` for S2's key.
  - `a caller who picks S1 out of S1 and S2 sees nothing from S2`: `both` with `sourceIds: [S1]` gets `null` for S2's README node, and gets S1's.
  - `no key or citation carries raw connector metadata`: for admin, walk `neighborhood(A, both, maxHops: 3, limit: 500)`. No node key, display name or citation `detail` value contains `Pat Example`, `pat@example.com`, `Smith` or `secret-client`. Pair this with `none`, which gets an empty neighborhood.
  - `deleting a linked page leaves the link but no home`:
    - delete B with `deleteDocumentByExternalId(db, S1, "docs/ops/setup.md")`;
    - for `u1`, B's node is still found through A's evidence, and `homeCitations([B.id])` is empty;
    - for `none`, B's node is `null`.
- [ ] **Step 2: Run them**

Run: `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan09 pnpm --filter @rag/graph test -- pages.live`
Expected: PASS, 7 tests run (none skipped). A failure is a bug in Task 3 or in the reads it exercises. Fix it there, never in the test.

- [ ] **Step 3: Commit**

```bash
git add packages/graph/src/pages.live.test.ts
git commit -m "test(graph): page graph leak test across scope, source pick and document ACLs"
```

### Task 7: Page links in graph context, behind `GRAPH_CONTEXT_LINKS`

**Files:**

- Create: `packages/graph/src/context-edges.ts`
- Modify:
  - `packages/graph/src/index.ts`
  - `packages/core/src/graph-env.ts` (Plan 2)
  - `packages/services/src/graph-context.ts` (Plan 2)
  - `env.example`: `GRAPH_CONTEXT_LINKS`, next to the Plan 2 graph block
- Test:
  - `packages/graph/src/context-edges.test.ts`
  - `packages/core/src/graph-env.test.ts`
  - `packages/services/src/graph-context.test.ts`
  - the `GraphContextOptions` literals in Plan 2's `ask.graph-context.test.ts` and `graph-answer.test.ts`

**Interfaces:**

- Consumes: Plan 2:
  - `GraphConfigSchema` and `graphFromEnv`;
  - `GraphContextOptions`, `graphContextOptions(config, mode)` and `expandWithGraphContext`;
  - `planGraphContext`;
  - the mocked `getKnowledgeBaseGraphAsk`, `listBuiltGraphSources` and `visibleGraphContextChunks`.
- Produces:
  - `config.graph.context.links: boolean`, read from `GRAPH_CONTEXT_LINKS`. The default is `false`, and only `true` or `false` is accepted. Anything else fails `loadConfig` with a `ValidationError` that names the variable.
  - `interface GraphContextEdges { startKinds: readonly NodeKind[]; edgeKinds: readonly EdgeKind[] }`
  - `graphContextEdges(opts: { links: boolean }): GraphContextEdges`:
    - `links: false` → `{ startKinds: ["cfr_section"], edgeKinds: ["cites"] }`, which is Plan 2's literals;
    - `links: true` → `{ startKinds: ["cfr_section", "document"], edgeKinds: ["cites", "links_to"] }`.

    Later plans add their context kinds here.

  - `GraphContextOptions` gains `startKinds: readonly NodeKind[]` and `edgeKinds: readonly EdgeKind[]`. `graphContextOptions` fills them from `graphContextEdges({ links: config.graph.context.links })`.
  - `expandWithGraphContext` step 3 passes `options.edgeKinds` and `options.startKinds` to `planGraphContext` in place of the literals. Nothing else in it changes. The early returns still come first, including the knowledge base's `ask` switch in `"ask"` mode.
  - Plan 10 (Task 22) later adds `GraphContextOptions.summaries` and widens `expandWithGraphContext`'s return to `{ results, summaries }`, and it updates this task's test literals. By the index's build order this plan lands first. If Plan 10 has already merged when this task runs, add `summaries: { passages: 0, documentsPerSummary: 20 }` to this task's new literals and read `.results`.

- [ ] **Step 1: Write the failing tests**
  - `context-edges.test.ts`: `keeps the eCFR kinds and adds page links only when asked`, with the two exact values above.
  - `graph-env.test.ts`: `GRAPH_CONTEXT_LINKS defaults to false and accepts only true or false`. `GRAPH_CONTEXT_LINKS=yes` fails `loadConfig`.
  - `graph-context.test.ts`, with a spying fake `GraphStore` and the mocked `@rag/db` reads:
    - `with GRAPH_CONTEXT_LINKS off the planner gets only the eCFR kinds`: `homeNodes` receives `kinds: ["cfr_section"]` and `neighborhood` receives `edgeKinds: ["cites"]`. The rest of the context is identical to Plan 2's test for the same input.
    - `with GRAPH_CONTEXT_LINKS on, a retrieved page adds the home passage of the page it links to`. The fake store has page A as the home node of retrieved document A, `links_to` A → B, and B's home citation in document B. The mocked `visibleGraphContextChunks` returns B's chunk, and it is appended with a zero score.
    - `link context still needs the knowledge base's ask switch in ask mode`: with the links flag on and `getKnowledgeBaseGraphAsk` false, the store records zero calls.
    - `graph_answer mode follows links without a knowledge-base switch, from built sources only`.
- [ ] **Step 2: Run them to verify they fail.** Run `pnpm --filter @rag/graph test -- context-edges && pnpm --filter @rag/core test -- graph-env && pnpm --filter @rag/services test -- graph-context`. Expected: FAIL.
- [ ] **Step 3: Implement.** Document `GRAPH_CONTEXT_LINKS` in `env.example`: default off; with it on, graph context also follows links between built markdown pages; it needs `GRAPH_ENABLED`, and in `ask` it also needs the knowledge base's switch. Add `startKinds` and `edgeKinds` to every `GraphContextOptions` literal in the existing tests.
- [ ] **Step 4: Run them to verify they pass, then run the eval gate.**
  1. Run `pnpm --filter @rag/graph test && pnpm --filter @rag/core test && pnpm --filter @rag/services test && pnpm --filter @rag/api test && pnpm --filter @rag/mcp test`. Expected: PASS.
  2. Run `pnpm eval` with every `GRAPH_*` variable unset, on this branch and on its base. Expected: the same summary for both. Record both in the commit body.
- [ ] **Step 5: Commit**

```bash
git add packages/graph/src/context-edges.ts packages/graph/src/context-edges.test.ts packages/graph/src/index.ts packages/core/src/graph-env.ts packages/core/src/graph-env.test.ts packages/services/src/graph-context.ts packages/services/src/graph-context.test.ts packages/services/src/ask.graph-context.test.ts packages/services/src/graph-answer.test.ts env.example
git commit -m "feat(services): page links in graph context behind GRAPH_CONTEXT_LINKS"
```

### Task 8: D-51 and the graph docs

**Files:**

- Modify:
  - `docs/architecture/DECISIONS.md`: an index row and a `### D-51` section
  - `docs/architecture/ARCHITECTURE.md`: one line in the graph row of "Invariants — don't break" (Plan 2)
  - `packages/graph/AGENTS.md`: a "Builders" section

- [ ] **Step 1: Write D-51, "Connector-metadata graph: pages from redacted text only".** Follow the existing record format: Date, Decision, Why, Rejected, Consequences, Status `active`, Source (the spec path in `~/dev/graphrag`). It covers:
  - **Decision:**
    - the `pages` builder: hierarchy, links and tags, from the redacted markdown and the `externalId`;
    - the rule that graph builders never key on `documents.metadata`;
    - person, mail and SharePoint-folder nodes left out by the owner's decision (PII), with the options weighed;
    - `GRAPH_CONTEXT_LINKS`, off by default;
    - no new tool until `graph_neighbors` (Plan 7);
    - the Task 4 parser result.
  - **Rejected:**
    - keys from raw metadata (`EXPOSABLE_METADATA_FIELDS`, and `pipeline.ts` stores it unredacted);
    - unkeyed hashes (reversible by guessing);
    - shipping `graph_neighbors` here (the code-tool identity rule).
  - **Consequences:**
    - the build-version change re-extracts every document of each built source once;
    - `ask` is unchanged until the flag is set;
    - the flag needs an evaluation on a documentation knowledge base before the owner turns it on.

  Its `Source` names this plan.

- [ ] **Step 2: Write the docs.**
  - `ARCHITECTURE.md`: "Graph builders read only redacted text and `externalId`; `documents.metadata` is stored raw and never becomes a graph key (D-51)."
  - `packages/graph/AGENTS.md` "Builders": the registered builders and the content signal that selects each one; that `GRAPH_BUILDERS` is the one registration point; and the redacted-text rule, word for word from Global Constraints.
- [ ] **Step 3: Check them.** Run `pnpm format:check`. Expected: PASS.
- [ ] **Step 4: Commit**

```bash
git add docs/architecture/DECISIONS.md docs/architecture/ARCHITECTURE.md packages/graph/AGENTS.md
git commit -m "docs: D-51 connector-metadata graph built from redacted text only"
```

---

## Done when

- **Engine.** In `~/dev/graphrag` on `feat/engine-metadata`:
  - `pnpm test && pnpm typecheck` pass, apart from failures already recorded in Task 1;
  - `dist-pack/graphrag-engine-0.3.0.tgz` is built;
  - its sha256 is in `packages/graph/AGENTS.md`.
- **generic-rag.** In `~/dev/generic-rag-graph-metadata` on `feat/graph-metadata`, all of these pass:
  - `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan09 pnpm -r build && pnpm -r --filter '!@rag/*e2e' run test`, with `pages.live` and the graph live suites running rather than skipping;
  - `pnpm typecheck`, `pnpm lint` and `pnpm format:check`;
  - `pnpm eval`, unchanged from the base with every `GRAPH_*` variable unset;
  - `docker build` for worker, api and mcp from the repo root.
- **The leak test passes.** That is Task 6, with Plans 1 and 2's leak cases still green.
- **Off means unchanged.**
  - With `GRAPH_ENABLED` unset, nothing new runs.
  - With `GRAPH_CONTEXT_LINKS` unset, `ask` and `graph_answer` plan exactly as in Plan 2.
  - The only effect on built sources is one re-extraction, from the new build version.
- **The owner's decision is recorded.** Leaving out person, mail and SharePoint-folder nodes is in D-51. No branch is pushed and no PR is opened without the owner's go-ahead.
