# Plan 6: Git connector with GitHub and Azure DevOps permission mirroring — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `git` source syncs the default branch of one allow-listed GitHub (Enterprise Cloud) or Azure DevOps repo. It mirrors that repo's read permissions into Plan 3's per-source access list, refreshes them on the `rag.refresh_acls` schedule, and a fidelity suite proves that the mirrored access equals the host's access on every search and graph read path.

**Architecture:** A new `git` connector in `@rag/connectors` talks to each host only through its REST API, through one injectable `fetch` seam. There is no `git` binary and no clone on disk: the worker image (`node:22-slim`) has no `git`, and Container Apps replicas keep no disk between jobs. A sync diffs the _included_ file set of the last synced commit against the default branch's tip, both read from the host's tree API, and pages through the changes with a small cursor. Content is fetched blob by blob. Host-specific code sits behind a `GitHost` plug-in with a GitHub and an Azure DevOps implementation. Permissions are read by `readSourceAcl()` (Plan 3's seam), once per repo per refresh, and written only by Plan 3's worker path. Every git source is created in `source_acl` mode, so none of its documents is ever served in `source` mode.

**Not in this plan:**

- Tree-sitter, `/code-structure` and code-aware chunking (Plan 5).
- Graph builders, the link job, reference resolution and the code tools (Plan 7).
- Service-call links (Plan 8).
- MCP sign-in and the code-tool identity rule (Plan 4).
- The SAML SSO user-mapping path for GitHub. Only Enterprise Managed Users mapping is built here, and `GITHUB_IDENTITY_MODE=saml` is refused at startup (see "§16 calls" below).
- Azure DevOps Server (on-premises) and GitHub Enterprise Server.
- A scheduled content sync. Git sources sync when an admin or a caller triggers `POST /sources/:id/sync`, as every source does today.
- Line fidelity of non-code text files (manifests, YAML, Terraform) through `/parse`. The connector passes bytes unchanged; what `/parse` does with a `.json` or `.yaml` file is Plan 5's and Plan 7's concern.

**Tech Stack:** TypeScript 5.9, Node ≥22.12, pnpm 9.12, Vitest 4, Zod, Drizzle ORM 0.45 with hand-written SQL migrations, pg-boss 12, Postgres 16. One new runtime dependency: `ignore@7.0.18` (MIT, no dependencies) in `@rag/connectors`, for `.gitignore` matching. GitHub App tokens are signed with `node:crypto` (RS256); Azure DevOps tokens come from the existing MSAL `createTokenProvider`.

**Spec:** `~/dev/graphrag/docs/superpowers/specs/2026-12-28-graphrag-design.md`: §2 (coding agents, ~200 repos, default branch only), §4 (unlabelled code, line numbers survive storage), §6 item 4 (the git connector and "Repo permission mirroring"), §10 ("Repo permissions need nothing extra"), §13 leak test, §14 step 4 (code tools stay off until the fidelity tests pass), §16. Plan 3: `docs/superpowers/plans/2026-12-28-plan-03-source-acl.md` ("Interfaces Plan 6 builds on"). Plan index: `docs/superpowers/plans/2026-12-28-graphrag-plan-index.md`.

## §16 calls made here (my calls)

1. **GitHub identity mode: Enterprise Managed Users (EMU) is built first.** An Entra-centred enterprise in a regulated boundary is the likelier fit, GHE.com data residency is EMU-only, and EMU's SCIM `externalId` is the Entra object id, so no per-user Graph lookup is needed. Mapping: SCIM `GET /scim/v2/enterprises/{enterprise}/Users` gives `userName → externalId` (with `active` and `roles`); GraphQL `enterprise(slug).ownerInfo.oidcProvider` (or `.samlIdentityProvider` when the OIDC provider is null) `.externalIdentities { scimIdentity { username } user { login } }` gives `login → userName`. Joining the two gives `login → oid`. A login that doesn't join, an inactive SCIM user, or a non-GUID `externalId` is unmapped and left out. **The SAML SSO path (`samlIdentity.nameId` resolved through Graph) is not built:** `GITHUB_IDENTITY_MODE` accepts only `emu`.
2. **GitHub App permissions** (one App, installed on each organization that owns an allow-listed repo): repository **Contents: read** and **Metadata: read**; organization **Members: read**; enterprise **Enterprise SCIM: read**. The GraphQL external-identities query may need more (an enterprise-owner-level permission). That is unverified, so the live smoke test (Task 10) runs it first and the decision record says it is provisional until it passes. The private key is a PEM file mounted from Key Vault (`GITHUB_APP_PRIVATE_KEY_PATH`), like `MS_CLIENT_CERT_PATH`.
3. **Azure DevOps identity: the existing `MS_*` Entra app.** Its tokens are requested for the Azure DevOps resource (`499b84ac-1321-427f-aa17-267ca6975798/.default`) through `createTokenProvider`, so managed identity, certificate and secret all work, with the existing cloud-family guard. The app is added to each Azure DevOps organization as a user with Basic access. It needs **Code (Read)**, **Graph (Read)**, **Identity (Read)**, **Security (Read)** and **Member Entitlement Management (Read)** in each project that holds an allow-listed repo. The Graph side (Task 7 guard) needs `GroupMember.Read.All`, which the group resolver already uses.
4. **"All enterprise members" for internal repos:** one Entra group, `GITHUB_ENTERPRISE_MEMBERS_GROUP_ID`, which must be the group assigned to the GitHub EMU enterprise application (nest several assigned groups under one parent), **excluding guest collaborators**. Guest collaborators can't read internal repos, so on every refresh the connector checks that no active SCIM guest is a transitive member of that group. If one is, or the variable is unset, internal repos read as `unreadable` (fail closed).
5. **No clone.** Content comes from the hosts' tree and blob APIs (above). The spec's "clones or fetches the default branch" is met by fetching the tip's tree and blobs.
6. **`.gitignore` and generated files.** Remote trees hold only committed files. A committed file that a `.gitignore` in the same tree matches is still skipped, and so are vendored, generated and binary files (Task 4 lists the rules).

## Global Constraints

- **Worktree and branch.** Never check out, stage or edit in `~/dev/generic-rag`; another session holds it. Plan 6 needs Plan 3's Interfaces, so it starts once `feat/source-acl` has Plan 3's Tasks 1–5.
  - While `feat/source-acl` is unmerged:
    `git -C ~/dev/generic-rag fetch origin && git -C ~/dev/generic-rag worktree add ~/dev/generic-rag-git-connector -b feat/git-connector feat/source-acl` (use `origin/feat/source-acl` if the branch exists only on the remote).
  - After it merges:
    `git -C ~/dev/generic-rag fetch origin && git -C ~/dev/generic-rag worktree add ~/dev/generic-rag-git-connector -b feat/git-connector origin/main`.
  - If the worktree was created on `feat/source-acl` and Plan 3 merges first, run `git rebase --onto origin/main feat/source-acl feat/git-connector` before merging.
  - Every path below is relative to `~/dev/generic-rag-git-connector`. On the fresh worktree run `pnpm install && pnpm -r build`.
- **Migration number.** One migration, `packages/db/drizzle/<NNNN>_git_source_kind.sql`, where `<NNNN>` is the base branch's journal tail tag number + 1. On `origin/main` today the tail is idx 33, `0034_graph_tables`, `when` 1811000000000. By the index's build order Plan 2 takes `0035` and Plan 3 `0036`, so this one is expected to be `0037_git_source_kind`; always take the next number on the base at execution time. `packages/db/src/migration-guard.test.ts` requires contiguous numbering (tag = idx + 1). The `when` must be strictly greater than the tail's: use `1814000000000` unless the tail is at or past it, then tail + `1000000000`. Several plans (2, 3, 4, 6) add migrations in parallel, so whichever branch merges second rebases, renumbers its file, journal `idx` and `tag`, raises `when` above the new tail, and re-runs `pnpm --filter @rag/db test -- migration-guard`.
- **No migration may use the value `'git'`.** Drizzle runs every pending migration in one transaction, and Postgres refuses a new enum value inside the transaction that added it. This migration only adds the value; no migration may mention it afterwards.
- **Decision record number.** Use the next free `D-<nn>` in `docs/architecture/DECISIONS.md` at execution time. D-45 is taken on `origin/main`. By the index's build order Plans 2, 3 and 4 expect D-46 to D-49, so this plan calls its record **D-49** and renumbers on rebase.
- **Test database.** Never the shared `rag` database. Once: `pnpm docker:up`, then `docker compose -f docker/docker-compose.yml exec -T postgres psql -U rag -d postgres -c "CREATE DATABASE rag_graph_plan06"`. Live tests: `TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan06`. E2E: `E2E_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan06 E2E_SKIP_DOCKER_UP=1`.
- **Tests never call real GitHub or Azure DevOps.** Unit tests pass a stub `fetch` that answers hand-written JSON in each API's documented shape, as `tests/e2e/src/fakes/fake-m365-tenant.ts` does for Graph. No captured host data. The only live calls are in the opt-in suite gated by `E2E_GIT_ACL_TARGET=live` (Task 10).
- **Package boundaries.** The connector reads; it never writes an access list (Plan 3, "A connector never writes the list"). Schema and SQL only in `@rag/db`; access decisions only in `@rag/services`; the worker never writes SQL; `@rag/core` stays a leaf; `@rag/connectors` gets no database dependency (the worker passes it a function, as it does the upload store for `custom`).
- **Fail closed.** `readSourceAcl` never throws and never returns a `resolved` list it didn't fully read. Every HTTP error (403 included), timeout, malformed body, unresolvable group or expansion limit is `{ kind: "unreadable", reason }` with a reason code. An unmapped user is left out of an otherwise `resolved` list (spec §6 item 4, "Fail closed").
- **Line numbers survive.** The connector returns each file's bytes exactly as the blob API gives them: no decoding, re-encoding or newline change.
- **Carried over from Plan 1.**
  - An 800-line hard cap per source file (pre-commit hook). `packages/db/src/queries.ts` is grandfathered: don't edit it. `packages/core/src/config-schema.ts` is at 770 lines, so the new schema lives in its own file.
  - Tests are colocated (`foo.ts` → `foo.test.ts`). DB-backed tests are `*.live.test.ts`; they skip without `TEST_DATABASE_URL` and create and drop their own database, as `packages/db/src/acl-enforcement.live.test.ts` does.
  - Every "can see" assertion is paired with an identity that sees nothing, and every "sees nothing" identity is shown to see something else.
  - A forbidden item is indistinguishable from a missing one.
  - Log through pino, never `console.*`. Log ids, counts and reason codes, never principals, logins, e-mail addresses or file content.
  - No lint or formatter config edits.
  - Conventional commits (`feat(connectors):`, `feat(db):`, `test(e2e):`, `docs:`), staging files by name.
- **No attribution lines in commit messages.** No push and no PR without the owner's go-ahead.

## Review Focus

1. **A collaborator's GitHub login can't be mapped to Entra** (a deprovisioned EMU user, a bot, a SCIM user with a non-GUID `externalId`). They must be left out while everyone else on the repo still reads it, and the refresh logs only a count. Test: Task 7, `an unmapped or inactive collaborator is left out, and the rest resolve`.
2. **An Azure DevOps deny entry applies to someone inside an allowed group.** The denied user must read nothing, through an ADO-local group or an Entra group alike. If the expansion can't finish, nobody scoped reads the repo. Tests: Task 8, `a deny on a user inside an allowed Entra group removes exactly that user` and `a deny that can't be fully expanded makes the repo unreadable`.
3. **A sync's base commit no longer exists** (a force-push that was garbage-collected) **or an admin changed the source's filters.** Files that left the repo or the included set must be deleted, not left searchable. Test: Task 5, `a full sync deletes stored files no longer included`.
4. **A file is renamed, starts matching `.gitignore`, grows past the size cap, or gains a "generated" marker.** The old document must go away in the same sync. Tests: Task 5, `a file that leaves the included set is deleted` and Task 6, `a changed file that becomes binary or generated is reported as a deletion`.
5. **A Stakeholder user in Azure DevOps is a member of a group that has Read on the repo.** Stakeholders can't open Azure Repos, so they must read nothing. Test: Task 8, `with any stakeholder in the organization, groups are expanded and stakeholders dropped`.
6. **An admin turns the source access list off on a git source, or creates a git source without it.** Private code would then be served to everyone the source is granted to. Both must be refused. Test: Task 9, `a git source cannot exist outside source_acl mode`.
7. **An internal repo's members group includes a guest collaborator.** Guests can't read internal repos on GitHub, so the repo must read as unreadable. Test: Task 7, `an internal repo whose members group holds an active guest is unreadable`.

---

### Task 1: Git host configuration

**Files:**

- Create: `packages/core/src/config-git.ts`
- Modify: `packages/core/src/config-schema.ts` (one field), `packages/core/src/config.ts` (one line in `loadConfig`), `packages/core/src/index.ts` (export), `env.example`
- Test: `packages/core/src/config-git.test.ts`

**Interfaces:**

- Produces (exported from `@rag/core`):
  - `GitHostsConfigSchema` (Zod) and `type GitHostsConfig = { github?: { appId: string; privateKeyPath: string; apiUrl: string; enterpriseSlug: string; identityMode: "emu"; membersGroupId: string | null }; azureDevOps?: { baseUrl: "https://dev.azure.com" } }`
  - `loadGitHostsConfig(env: NodeJS.ProcessEnv): GitHostsConfig | undefined`
  - `Config["git"]` (via `git: GitHostsConfigSchema.optional()` in `config-schema.ts`, set in `loadConfig` as `git: loadGitHostsConfig(env)`)

Env (each commented in `env.example`, beside the `MS_*` block):

| Variable                             | Rule                                                                                                                |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `GITHUB_APP_ID`                      | Turns GitHub on. Digits only.                                                                                       |
| `GITHUB_APP_PRIVATE_KEY_PATH`        | Required with `GITHUB_APP_ID`. A PEM file (Key Vault mount).                                                        |
| `GITHUB_API_URL`                     | Default `https://api.github.com`. Must be `https://api.github.com` or `https://api.<subdomain>.ghe.com`.            |
| `GITHUB_ENTERPRISE_SLUG`             | Required with `GITHUB_APP_ID`.                                                                                      |
| `GITHUB_IDENTITY_MODE`               | Default `emu`. `saml` throws `ValidationError("GITHUB_IDENTITY_MODE=saml is not supported yet; only emu")`.         |
| `GITHUB_ENTERPRISE_MEMBERS_GROUP_ID` | Optional Entra group object id (GUID). Unset: internal repos read as unreadable.                                    |
| `AZURE_DEVOPS_ENABLED`               | `true` turns Azure DevOps on. Requires `MS_*` credentials (`loadMicrosoftConfig` returns non-undefined), or throws. |

Messages name variables, never values (the convention in `config-providers.ts`).

- [ ] **Step 1: Write the failing tests** in `config-git.test.ts`

`returns undefined when neither host is configured`, `GitHub needs the private key path and enterprise slug`, `GITHUB_API_URL accepts api.github.com and api.<sub>.ghe.com only`, `GITHUB_IDENTITY_MODE=saml is refused`, `a members group id must be a GUID`, `Azure DevOps needs Microsoft credentials`, `error messages never contain a value` (set every variable to `s3cr3t-<name>` where allowed; no message contains `s3cr3t`).

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/core test -- config-git`
Expected: FAIL (module `./config-git.js` not found)

- [ ] **Step 3: Implement `config-git.ts`, the schema field, the `loadConfig` line and the `env.example` block**

- [ ] **Step 4: Run them to verify they pass**

Run: `pnpm --filter @rag/core build && pnpm --filter @rag/core test && node scripts/check-file-sizes.mjs`
Expected: PASS; `config-schema.ts` and `config.ts` under 800 lines

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/config-git.ts packages/core/src/config-git.test.ts packages/core/src/config-schema.ts packages/core/src/config.ts packages/core/src/index.ts env.example
git commit -m "feat(core): git host configuration for GitHub and Azure DevOps"
```

### Task 2: The code-document contract and the host HTTP layer

**Files:**

- Create: `packages/core/src/git-document.ts`, `packages/connectors/src/git/http.ts`, `packages/connectors/src/git/github-auth.ts`, `packages/connectors/src/git/azdo-auth.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/src/git-document.test.ts`, `packages/connectors/src/git/http.test.ts`, `packages/connectors/src/git/github-auth.test.ts`

**Interfaces:**

- Consumes: `createRetryPolicy` (`../util/retry.js`), `mapApiError` (`../util/errors.js`), `createTokenProvider`, `GraphCredentials` (`../microsoft/token-provider.js`), `ConnectorAuthError`, `ConnectorTransientError` from `@rag/core`.
- Produces, in `@rag/core` (the contract Plan 7 reads; see "Interfaces Plan 7 builds on"):
  - `GIT_CODE_LANGUAGES = ["typescript", "tsx", "javascript", "python", "java", "csharp", "go"] as const` and `type GitCodeLanguage`
  - `type GitHostKind = "github" | "azure-devops"`
  - `interface GitDocumentFacts { schemaVersion: 1; host: GitHostKind; repo: string; path: string; commitSha: string; blobSha: string; language: GitCodeLanguage | null; defaultBranch: string }`
  - `GitDocumentFactsSchema` (Zod, strict; `commitSha` and `blobSha` are 40 lower-case hex)
  - `readGitDocumentFacts(metadata: Record<string, unknown>): GitDocumentFacts | null`: parses `metadata.extra.git`; anything malformed is `null`
  - `GIT_DEFAULT_MAX_FILE_BYTES = 1_048_576`, `GIT_MAX_FILE_BYTES_CEILING = 2_097_152` (Plan 5's `PARSER_MAX_CODE_BYTES` default)
  - `GitSourceConfigSchema` (Zod, strict, discriminated on `host`) and `type GitSourceConfig`: `{ host: "github"; owner: string; repo: string; maxFileBytes?: number; excludePaths?: string[] }` or `{ host: "azure-devops"; organization: string; project: string; repository: string; maxFileBytes?: number; excludePaths?: string[] }`. `maxFileBytes` is an integer in `1…GIT_MAX_FILE_BYTES_CEILING`, default `GIT_DEFAULT_MAX_FILE_BYTES`; `excludePaths` has at most 200 entries of at most 200 characters. Names match `^[A-Za-z0-9._-]{1,100}$` (Azure DevOps project and repository also allow spaces). It lives in `@rag/core` because both `@rag/connectors` (Task 6) and `@rag/services` (Task 9) parse it, and `@rag/services` doesn't depend on `@rag/connectors`.
  - `gitLanguageForPath(path: string): GitCodeLanguage | null`: the suffix table of Plan 5's `/code-structure` contract (`.ts .mts .cts` → `typescript`; `.tsx` → `tsx`; `.js .jsx .mjs .cjs` → `javascript`; `.py .pyi` → `python`; `.java` → `java`; `.cs` → `csharp`; `.go` → `go`), on the lower-cased suffix
- Produces, in `@rag/connectors` (`src/git/`):
  - `interface GitHttp { json<T>(url: string, init?: { method?: "GET" | "POST"; body?: unknown; accept?: string }): Promise<T>; jsonPages<T>(url: string, pick: (body: unknown) => T[]): AsyncGenerator<T>; bytes(url: string, accept: string, maxBytes: number): Promise<Buffer> }`
  - `createGitHttp(opts: { authorize: () => Promise<string>; allowedHosts: readonly string[]; fetch?: typeof fetch; timeoutMs?: number; retry?: RetryPolicy; context: string }): GitHttp`
  - `GIT_HTTP_TIMEOUT_MS = 30_000`, `MAX_JSON_BYTES = 16 * 1024 * 1024`
  - `createGitHubAppAuth(opts: { appId: string; privateKeyPath: string; apiUrl: string; fetch?: typeof fetch; now?: () => number }): { installationToken(owner: string): Promise<string> }`
  - `AZURE_DEVOPS_SCOPE = "499b84ac-1321-427f-aa17-267ca6975798/.default"` and `createAzureDevOpsAuth(creds: GraphCredentials): () => Promise<string>`

Rules:

- `GitHttp` refuses any URL whose host isn't in `allowedHosts` before dialing (a `Link` header or an API-returned URL can't send the token elsewhere), and calls `fetch` with `redirect: "error"`. Every response goes through the retry policy (429/503/504, `Retry-After`), then `mapApiError` semantics: 401/403 → `ConnectorAuthError`, 429/5xx/network → `ConnectorTransientError`, 404 → `GitNotFoundError` (a new class in `http.ts`, so callers can tell "gone" from "failed"). A body over its cap is a `ConnectorTransientError`. `jsonPages` follows GitHub's `Link: rel="next"` and Azure DevOps' `x-ms-continuationtoken` header, at most 1,000 pages.
- `createGitHubAppAuth` signs an RS256 JWT with `node:crypto` (`iat` now − 60 s, `exp` now + 540 s, `iss` app id), calls `GET {apiUrl}/orgs/{owner}/installation` (falling back to `/users/{owner}/installation` on 404), then `POST {apiUrl}/app/installations/{id}/access_tokens`, and caches each token until 5 minutes before its `expires_at`. It re-reads the PEM when the file's mtime or size changes (as `token-provider.ts` does for certificates).
- `createAzureDevOpsAuth` returns `() => createTokenProvider(creds)(AZURE_DEVOPS_SCOPE)`.

- [ ] **Step 1: Write the failing tests**

`git-document.test.ts`: `reads valid facts and rejects malformed ones` (wrong `schemaVersion`, upper-case sha, unknown host, missing `extra`), `maps every suffix in Plan 5's table and nothing else` (`README.md`, `Dockerfile`, `x.d.ts` → `typescript`), `the source config is strict per host and bounds maxFileBytes and excludePaths`.

`http.test.ts` (stub `fetch`): `refuses a host outside the allow-list before calling fetch`, `follows Link next pages and continuation tokens`, `maps 401 and 403 to ConnectorAuthError and 404 to GitNotFoundError`, `retries 429 honouring Retry-After`, `refuses a body over its cap`, `never follows a redirect`.

`github-auth.test.ts`: `signs a JWT the stub can verify with the public key and caches the installation token`, `refreshes the token five minutes before expiry`, `falls back to the user installation on 404`.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/core test -- git-document && pnpm --filter @rag/connectors test -- git/http git/github-auth`
Expected: FAIL (modules not found)

- [ ] **Step 3: Implement the four files**; export the core ones from `packages/core/src/index.ts`

- [ ] **Step 4: Run them to verify they pass**

Run: `pnpm --filter @rag/core build && pnpm --filter @rag/core test -- git-document && pnpm --filter @rag/connectors test -- git/`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/git-document.ts packages/core/src/git-document.test.ts packages/core/src/index.ts packages/connectors/src/git/http.ts packages/connectors/src/git/http.test.ts packages/connectors/src/git/github-auth.ts packages/connectors/src/git/github-auth.test.ts packages/connectors/src/git/azdo-auth.ts
git commit -m "feat(connectors): git document contract and host HTTP layer"
```

### Task 3: Host plug-ins for content (GitHub and Azure DevOps)

**Files:**

- Create: `packages/connectors/src/git/host.ts`, `packages/connectors/src/git/github-host.ts`, `packages/connectors/src/git/azdo-host.ts`
- Test: `packages/connectors/src/git/github-host.test.ts`, `packages/connectors/src/git/azdo-host.test.ts`, fixtures under `packages/connectors/src/git/fixtures/` (hand-written JSON)

**Interfaces:**

- Consumes: Task 2 (`GitHttp`, `GitNotFoundError`).
- Produces:
  - `interface RepoInfo { repo: string; defaultBranch: string; visibility: "public" | "private" | "internal"; disabled: boolean; webUrl: string; projectId?: string; repositoryId?: string }`. `repo` is the slug: `owner/name` (GitHub) or `organization/project/name` (Azure DevOps), lower-cased.
  - `interface TreeEntry { path: string; blobSha: string; size: number; kind: "blob" | "symlink" | "submodule" | "executable" }`
  - `interface CommitInfo { sha: string; treeSha: string; committedAt: string }`
  - `interface GitHost { readonly kind: GitHostKind; repoInfo(): Promise<RepoInfo>; head(branch: string): Promise<CommitInfo>; commit(sha: string): Promise<CommitInfo>; tree(treeSha: string): Promise<TreeEntry[]>; blob(blobSha: string, maxBytes: number): Promise<Buffer>; fileUrl(info: RepoInfo, commitSha: string, path: string): string }`
  - `createGitHubHost(http: GitHttp, apiUrl: string, owner: string, name: string): GitHost`
  - `createAzureDevOpsHost(http: GitHttp, organization: string, project: string, repository: string): GitHost`

API calls (exact):

| Method     | GitHub                                                                                                                               | Azure DevOps (`https://dev.azure.com/{org}/{project}/_apis/git/repositories`, `api-version=7.1`)                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `repoInfo` | `GET /repos/{o}/{r}` (`default_branch`, `visibility`, `archived` is not `disabled`)                                                  | `GET .../{repository}` (`defaultBranch` without `refs/heads/`, `isDisabled`, `project.id`, `id`, `project.visibility`) |
| `head`     | `GET /repos/{o}/{r}/branches/{branch}` (`commit.sha`, `commit.commit.tree.sha`, `commit.commit.committer.date`)                      | `GET .../{id}/refs?filter=heads/{branch}` then `commit`                                                                |
| `commit`   | `GET /repos/{o}/{r}/git/commits/{sha}`                                                                                               | `GET .../{id}/commits/{sha}` (`treeId`, `committer.date`)                                                              |
| `tree`     | `GET /repos/{o}/{r}/git/trees/{sha}?recursive=1`; when `truncated` is true, walk sub-trees one level at a time (non-recursive calls) | `GET .../{id}/trees/{sha}?recursive=true` (`treeEntries[].relativePath`, `objectId`, `gitObjectType`, `mode`, `size`)  |
| `blob`     | `GET /repos/{o}/{r}/git/blobs/{sha}`, `Accept: application/vnd.github.raw+json`                                                      | `GET .../{id}/blobs/{sha}?$format=octetstream`                                                                         |

Modes: `100644` → `blob`, `100755` → `executable`, `120000` → `symlink`, `160000` → `submodule`. Tree entries are returned sorted by `path` (byte order). Azure DevOps project visibility `public` → `public`, else `private` (Azure DevOps has no `internal`). `fileUrl`: GitHub `https://<web host>/{o}/{r}/blob/{commitSha}/{path}`, where the web host is `github.com` for `api.github.com` and `<sub>.ghe.com` for `api.<sub>.ghe.com`; Azure DevOps `https://dev.azure.com/{org}/{project}/_git/{repo}?path=/{path}&version=GC{commitSha}`. Each path segment is URL-encoded.

- [ ] **Step 1: Write the failing tests** (one per host, stub `fetch` serving the fixtures)

Both: `reads repo info and the default branch head`, `lists a tree as sorted blob entries with symlinks and submodules marked`, `fetches a blob's raw bytes unchanged` (fixture bytes include CRLF, a BOM and a form feed; the result is byte-equal), `a missing commit or tree is GitNotFoundError`, `builds the file URL at a commit`. GitHub only: `walks sub-trees when the recursive listing is truncated`, `maps api.<sub>.ghe.com to its web host`. Azure DevOps only: `a disabled repository is reported as disabled`.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/connectors test -- github-host azdo-host`
Expected: FAIL (modules not found)

- [ ] **Step 3: Implement `host.ts`, `github-host.ts`, `azdo-host.ts`**

- [ ] **Step 4: Run them to verify they pass**

Run: same as Step 2
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/connectors/src/git/host.ts packages/connectors/src/git/github-host.ts packages/connectors/src/git/github-host.test.ts packages/connectors/src/git/azdo-host.ts packages/connectors/src/git/azdo-host.test.ts packages/connectors/src/git/fixtures
git commit -m "feat(connectors): GitHub and Azure DevOps content plug-ins"
```

### Task 4: Which files are included

**Files:**

- Create: `packages/connectors/src/git/filters.ts`
- Modify: `packages/connectors/package.json` (add `"ignore": "7.0.18"`), `pnpm-lock.yaml` (through `pnpm install`)
- Test: `packages/connectors/src/git/filters.test.ts`

**Interfaces:**

- Consumes: Task 3 (`TreeEntry`, `GitHost.blob` for `.gitignore` and `.gitattributes` contents).
- Produces:
  - `GIT_FILTER_VERSION = 1` (bump whenever a rule below changes; it is part of the filter fingerprint)
  - `interface FilterOptions { maxFileBytes: number; excludePaths: readonly string[] }`
  - `filterFingerprint(opts: FilterOptions): string`: sha256 hex of `JSON.stringify({ v: GIT_FILTER_VERSION, ...opts })` with `excludePaths` sorted
  - `includedFiles(tree: readonly TreeEntry[], readText: (blobSha: string) => Promise<string>, opts: FilterOptions): Promise<{ included: Map<string, TreeEntry>; oversize: number }>`: path → entry
  - `contentSkipReason(bytes: Buffer): "binary" | "notUtf8" | "generated" | null`

Tree-level rules (decide inclusion without content; applied in this order):

1. Only `blob` and `executable` entries; symlinks and submodules are out.
2. `.gitignore` files anywhere in the tree, each scoped to its directory, with git's precedence (deeper files win; `!` re-includes). Matched with `ignore`. A `.gitignore` larger than 64 KB is ignored and logged.
3. The root `.gitattributes`: paths with `linguist-vendored`, `linguist-generated` or `binary` set are out.
4. Vendored directories, at any depth: `node_modules/`, `vendor/`, `third_party/`, `third-party/`, `bower_components/`, `.yarn/`, `Pods/`, `.git/`.
5. Generated and lock files: `*.min.js`, `*.min.css`, `*.map`, `*.pb.go`, `*_pb2.py`, `*_pb2_grpc.py`, `*.g.cs`, `*.designer.cs`, `*.Designer.cs`, `*.generated.*`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `go.sum`, `poetry.lock`, `Cargo.lock`, `composer.lock`, `Gemfile.lock`.
6. Binary by extension: images, audio, video, fonts, archives, office documents, PDFs and compiled artifacts (`.png .jpg .jpeg .gif .bmp .ico .webp .svgz .mp3 .wav .mp4 .mov .woff .woff2 .ttf .otf .eot .zip .gz .tgz .bz2 .xz .7z .jar .war .ear .class .dll .exe .so .dylib .a .o .pdb .pdf .doc .docx .xls .xlsx .ppt .pptx .bin .dat .db .sqlite`).
7. The source's `excludePaths` (gitignore syntax, from the repo root).
8. `size > maxFileBytes` is out and counted in `oversize`.

Content rules (`contentSkipReason`, after the blob is fetched): a NUL byte in the first 8,000 bytes is `binary` (git's heuristic); bytes that aren't strict UTF-8 (`new TextDecoder("utf-8", { fatal: true })`) are `notUtf8`; `@generated` or `Code generated` … `DO NOT EDIT` in the first five lines is `generated`.

- [ ] **Step 1: Write the failing tests**

`skips symlinks, submodules, vendored directories, lock files and binary extensions`, `honours nested .gitignore files with negation and directory scope`, `honours root .gitattributes linguist-generated, linguist-vendored and binary`, `applies the source's excludePaths`, `counts files over maxFileBytes as oversize`, `flags NUL bytes, invalid UTF-8 and generated markers`, `the fingerprint changes with the rules, the cap and the exclude list, but not with their order`.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm install && pnpm --filter @rag/connectors test -- git/filters`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement `filters.ts`**

- [ ] **Step 4: Run them to verify they pass**

Run: same as Step 2
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/connectors/package.json pnpm-lock.yaml packages/connectors/src/git/filters.ts packages/connectors/src/git/filters.test.ts
git commit -m "feat(connectors): git file inclusion rules"
```

### Task 5: Change sets and the sync cursor

**Files:**

- Create: `packages/connectors/src/git/changes.ts`
- Test: `packages/connectors/src/git/changes.test.ts`

**Interfaces:**

- Consumes: Task 4 (`includedFiles`, `filterFingerprint`), Task 3 (`GitHost`, `TreeEntry`), `makeCursorCodec` (`../util/cursor.js`).
- Produces:
  - `type GitCursor = { v: 1; phase: "idle"; commit: string; filter: string } | { v: 1; phase: "sync"; target: string; base: string | null; filter: string; after: string | null }`
  - `gitCursorCodec`: built with `makeCursorCodec`; a malformed cursor is `ValidationError("invalid git cursor")`
  - `type Change = { path: string; action: "upsert"; entry: TreeEntry } | { path: string; action: "delete" }`
  - `computeChanges(input: { host: GitHost; target: CommitInfo; base: CommitInfo | null; opts: FilterOptions; storedExternalIds: () => Promise<string[]> }): Promise<{ changes: Change[]; oversize: number }>`

Algorithm:

- **Delta** (`base` present): `included(base)` and `included(target)` are each computed with **that commit's own** `.gitignore`/`.gitattributes` and the current options. Upsert every target path that is new or whose `blobSha` differs; delete every base path not in target. So a file that starts matching `.gitignore`, crosses the size cap or is renamed (delete + upsert) is handled without content.
- **Full** (`base` null): upsert every target path; delete every id from `storedExternalIds()` that isn't in `included(target)`.
- `changes` are sorted by `path` (byte order), one entry per path.

When `computeChanges` is given a `base`, the caller has already checked that the cursor's `filter` equals the current fingerprint; otherwise the caller passes `base: null`.

- [ ] **Step 1: Write the failing tests** (an in-memory `GitHost` stub holding two commits' trees and blobs)

- `a delta upserts new and changed files and deletes removed ones`
- `a renamed file is a delete and an upsert`
- `a file that leaves the included set is deleted` (three cases: a `.gitignore` added in target that matches it, a size that crosses the cap, a move under `vendor/`)
- `a file that joins the included set is upserted although its blob is unchanged` (a `.gitignore` line removed in target)
- `a full sync deletes stored files no longer included` (stored ids include a deleted file and an ignored one; both deleted; an included one is upserted)
- `changes are sorted by path with one entry per path`
- `the cursor round-trips and a malformed one is a ValidationError`

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/connectors test -- git/changes`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement `changes.ts`**

- [ ] **Step 4: Run them to verify they pass**

Run: same as Step 2
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/connectors/src/git/changes.ts packages/connectors/src/git/changes.test.ts
git commit -m "feat(connectors): git change sets and the sync cursor"
```

### Task 6: The `git` connector, source kind and worker wiring

**Files:**

- Create: `packages/connectors/src/git/config.ts`, `packages/connectors/src/git/index.ts`, `packages/connectors/src/git/AGENTS.md`, `packages/db/drizzle/<NNNN>_git_source_kind.sql`, `packages/db/src/source-external-ids.ts`
- Modify: `packages/core/src/types.ts` (`SourceKind` gains `"git"`), `packages/db/src/schema.ts` (`sourceKindEnum` gains `"git"`), `packages/db/drizzle/meta/_journal.json`, `packages/db/src/index.ts`, `packages/connectors/src/factory.ts`, `packages/connectors/src/index.ts`, `apps/worker/src/deps.ts`
- Test: `packages/connectors/src/git/index.test.ts`, `packages/connectors/src/factory.test.ts` (add cases), `packages/db/src/source-external-ids.live.test.ts`, `apps/worker/src/deps.test.ts` (add a case)

**Interfaces:**

- Consumes: Tasks 1–5; `GroupResolver` from `@rag/core`; `GraphCredentials`.
- Produces:
  - `parseGitConnectorConfig(raw: Record<string, unknown>): GitSourceConfig` in `src/git/config.ts`: `GitSourceConfigSchema` (Task 2) with defaults applied; a failure is `ValidationError` naming the field, never the value
  - `interface GitConnectorEnv { hosts: GitHostsConfig; microsoft?: GraphCredentials; groupResolver?: GroupResolver; storedExternalIds?: (sourceId: string) => Promise<string[]>; fetch?: typeof fetch }`
  - `ConnectorEnv` (`factory.ts`) gains `git?: GitConnectorEnv`
  - `class GitConnector implements Connector` with `readonly kind = "git"` and `constructor(sourceId: string, rawConfig: Record<string, unknown>, env: GitConnectorEnv, logger: Logger)`
  - `@rag/connectors` exports `GitConnector`, `GitConnectorEnv` and `gitCursorCodec` (Task 5) from `src/index.ts`
  - `listSourceExternalIds(db: Db, sourceId: string): Promise<string[]>` in `@rag/db` (every `external_id` of the source, ordered; one query)
  - `SourceKind` and `sourceKindEnum` include `"git"`

Migration (exact):

```sql
-- Git source kind (Plan 6, D-49). Hand-written, forward-only.
-- NO migration may use the value 'git': drizzle applies pending migrations in
-- one transaction, and Postgres refuses a new enum value in the transaction
-- that added it.
ALTER TYPE "public"."source_kind" ADD VALUE 'git';
```

Connector behavior:

- **Construction** throws `ValidationError` when the source's host isn't configured (`env.hosts.github` / `env.hosts.azureDevOps`), as the Microsoft connectors do for missing credentials. It builds one `GitHttp` per instance (GitHub: `authorize` = the installation token for `owner`; allowed host = `GITHUB_API_URL`'s host. Azure DevOps: `createAzureDevOpsAuth(env.microsoft)`; allowed hosts `dev.azure.com`, `vssps.dev.azure.com`, `vsaex.dev.azure.com`).
- **`validate()`**: `repoInfo()`. `GitNotFoundError` becomes `ValidationError("git: repository not found, or the app is not installed on it")`; a disabled repo is `ValidationError("git: repository is disabled")`.
- **`list({ cursor, maxItems })`**:
  - With no cursor, or an `idle` cursor: read `repoInfo()` and `head(defaultBranch)`. An `idle` cursor at the same commit with the same filter fingerprint returns `{ documents: [], nextCursor: <same>, done: true }`. Otherwise start a `sync` cursor with `target` = head, `base` = the idle commit when its `filter` matches (else `null`), and `after: null`.
  - With a `sync` cursor: compute the change set once per connector instance (cached by `target`, `base` and `filter`). A `base` commit that is `GitNotFoundError` falls back to a full change set. Take the next `maxItems` changes with `path > after`. Fetch the upserts' blobs, at most 8 at a time. A blob with a `contentSkipReason` becomes a deletion. If the `target` tree or a blob is `GitNotFoundError` (a force-push mid-sync), return no documents and a `sync` cursor restarted at the new head with the same `base`, `done: false`.
  - When no changes remain, `nextCursor` is `{ phase: "idle", commit: target, filter }` and `done: true`. `skippedOversize` reports the change set's `oversize` count on the first page only.
- **`fetch(externalId)`**: reads `repoInfo`, `head`, the head's tree and that path's blob. A path that isn't in the included set, or that has a `contentSkipReason`, is `ValidationError("git: <path> is not an included file on the default branch")`.
- **Every document** (exact shape; "Interfaces Plan 7 builds on"): `externalId` and `title` are the repo-relative POSIX path; `mimeType` is `text/markdown` for `.md`, `.markdown` and `.mdx`, otherwise `text/plain`; `modifiedAt` is the target commit's `committedAt`; `content` is the blob's bytes unchanged; `fileLabel` is `{ status: "unlabelled" }` (spec §4); there is no `acl`; `metadata` is `{ title: path, path, mimeType, sizeBytes, url: host.fileUrl(...), extra: { git: GitDocumentFacts } }` with `language: gitLanguageForPath(path)`.
- **`storedExternalIds`** absent: a full sync reports no deletions and logs `marker: "git.full_sync_without_stored_ids"` once.
- No `readSourceAcl` yet; Tasks 7–8 add it.

Factory: `case "git": return new GitConnector(source.id, source.config, env.git ?? fail(), scoped)`, where a missing `env.git` is `ValidationError("git connector requires GITHUB_APP_ID or AZURE_DEVOPS_ENABLED")`. `apps/worker/src/deps.ts` passes `git: config.git && { hosts: config.git, microsoft: <the same GraphCredentials it passes as microsoft>, groupResolver: core.groupResolver, storedExternalIds: (id) => listSourceExternalIds(db, id) }`.

- [ ] **Step 1: Write the failing tests**

`index.test.ts` (an in-memory `GitHost` behind a stub `fetch`, GitHub fixtures):

- `a first sync lists every included file in path order across pages and ends idle`
- `an idle cursor at the same commit lists nothing`
- `a delta sync after a push returns only changed files and deletions`
- `a changed file that becomes binary or generated is reported as a deletion`
- `a filter change runs a full sync with stored-id deletions`
- `a vanished base commit falls back to a full sync`
- `a force-push mid-sync restarts at the new head`
- `documents carry the exact contract: path, unlabelled, no acl, git facts, bytes unchanged` (a CRLF file is byte-equal)
- `fetch of an excluded path is a ValidationError`
- `validate maps a missing repo and a disabled repo to ValidationError and 401 to ConnectorAuthError`
- `the same flow works against the Azure DevOps fixtures` (first sync and one delta)

`factory.test.ts`: `builds a git connector` and `refuses a git source without a configured host`. `source-external-ids.live.test.ts`: `lists one source's external ids and nothing of another source's`. `deps.test.ts`: `makeConnector builds a git connector with the stored-ids function`.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/connectors test -- git/index factory && TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan06 pnpm --filter @rag/db test -- source-external-ids`
Expected: FAIL (modules not found)

- [ ] **Step 3: Implement the connector, the config, the migration, `listSourceExternalIds`, the factory case and the worker wiring.** `src/git/AGENTS.md` states: REST only (no clone), the fetch seam, the fail-closed rules, fixtures are hand-written, and the permission mapping is provisional until the live suite (Task 10) passes.

- [ ] **Step 4: Run them, the migration guard and the builds, to verify they pass**

Run: `pnpm -r build && pnpm --filter @rag/connectors test && TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan06 pnpm --filter @rag/db test -- source-external-ids migration-guard && pnpm --filter @rag/worker test -- deps`
Expected: PASS; the guard is green

- [ ] **Step 5: Commit**

```bash
git add packages/connectors/src/git/config.ts packages/connectors/src/git/index.ts packages/connectors/src/git/index.test.ts packages/connectors/src/git/AGENTS.md packages/connectors/src/factory.ts packages/connectors/src/factory.test.ts packages/connectors/src/index.ts packages/core/src/types.ts packages/db/src/schema.ts packages/db/drizzle/<NNNN>_git_source_kind.sql packages/db/drizzle/meta/_journal.json packages/db/src/source-external-ids.ts packages/db/src/source-external-ids.live.test.ts packages/db/src/index.ts apps/worker/src/deps.ts apps/worker/src/deps.test.ts
git commit -m "feat(connectors): git connector syncing a repo's default branch"
```

### Task 7: GitHub permission mirroring

**Files:**

- Create: `packages/connectors/src/git/github-identities.ts`, `packages/connectors/src/git/github-acl.ts`
- Modify: `packages/connectors/src/git/index.ts` (`readSourceAcl` for `host: "github"`)
- Test: `packages/connectors/src/git/github-identities.test.ts`, `packages/connectors/src/git/github-acl.test.ts`

**Interfaces:**

- Consumes: Task 2 (`GitHttp`), Task 3 (`RepoInfo`), `userPrincipal`, `groupPrincipal`, `tenantPrincipal`, `AclReading`, `GroupResolver` from `@rag/core`.
- Produces:
  - `interface EmuIdentityMap { oidByLogin: ReadonlyMap<string, string>; activeGuestOids: readonly string[] }` (logins lower-cased)
  - `readEmuIdentityMap(http: GitHttp, apiUrl: string, enterpriseSlug: string): Promise<EmuIdentityMap>` (throws on any failure; never partial)
  - `createEmuIdentityCache(ttlMs: number, now?: () => number): { get(key: string, load: () => Promise<EmuIdentityMap>): Promise<EmuIdentityMap> }`, process-wide, `EMU_IDENTITY_CACHE_MS = 600_000`; a failed load is not cached; concurrent loads share one promise
  - `readGitHubSourceAcl(input: { http: GitHttp; host: GitHost; apiUrl: string; owner: string; repo: string; hosts: NonNullable<GitHostsConfig["github"]>; tenantId: string | null; groupResolver?: GroupResolver; identities: () => Promise<EmuIdentityMap>; log: Logger }): Promise<AclReading>`

Mapping (spec §6 item 4; reason codes in backticks):

- `repoInfo().visibility` is read on every refresh.
  - **public**: `[tenantPrincipal(tenantId)]`; no tenant id (no `MS_*` config) is `noTenant`.
  - **private**: the mapped readers below.
  - **internal**: `group:<membersGroupId>` plus the mapped readers (an explicitly added guest collaborator keeps access). No members group is `noMembersGroup`. Every `activeGuestOids` entry is checked with `groupResolver.resolve(oid)`; if any result holds the members group, the reading is `guestInMembersGroup`. No `groupResolver` is `noGroupResolver`.
- **Mapped readers**: `GET /repos/{o}/{r}/collaborators?affiliation=all&permission=pull&per_page=100`, every page. This covers direct grants, team grants, the org's base permission and org owners. Entries with `type` other than `User` are skipped. Each `login` (lower-cased) maps through `oidByLogin` to `userPrincipal(oid)`. An unmapped login is left out and counted.
- **EMU identity map**:
  - SCIM: `GET {apiUrl}/scim/v2/enterprises/{slug}/Users?startIndex=<n>&count=100` until `startIndex > totalResults`. Keep `userName → { externalId, active, guest }`, where `guest` means any `roles[].value` matches `/guest/i`. An `externalId` that isn't a GUID is unmapped.
  - GraphQL: `POST {apiUrl}/graphql` with `query($slug:String!,$after:String){ enterprise(slug:$slug){ ownerInfo{ oidcProvider{ externalIdentities(first:100,after:$after){ pageInfo{ hasNextPage endCursor } nodes{ scimIdentity{ username } user{ login } } } } samlIdentityProvider{ externalIdentities(first:100,after:$after){ pageInfo{ hasNextPage endCursor } nodes{ scimIdentity{ username } user{ login } } } } } } }`. Use whichever provider is non-null. Both null, or a GraphQL `errors` array, throws.
  - Join on `username`. Only `active` users enter `oidByLogin`. Active guests' oids go to `activeGuestOids`.
- Any thrown error (a host call, the identity map) is `unreadable` with the error's class as reason (`authFailed`, `transient`, `notFound`, `malformedResponse`, `identityMapFailed`).
- One `git.acl.read` log line per reading: `sourceId`, `visibility`, `principals`, `unmappedUsers`, `reason`. No logins.

- [ ] **Step 1: Write the failing tests** (stub `fetch` with hand-written SCIM, GraphQL and REST bodies)

`github-identities.test.ts`: `joins SCIM and GraphQL into login → oid`, `inactive users and non-GUID externalIds are not mapped`, `active guests are listed`, `falls back to the SAML provider when the OIDC provider is null`, `a GraphQL errors array or a failed page throws`, `the cache reuses a load within the TTL, shares concurrent loads and never caches a failure`.

`github-acl.test.ts`:

- `a private repo resolves its direct, team and base-permission collaborators` (three fixture collaborators, each mapped)
- `an unmapped or inactive collaborator is left out, and the rest resolve`
- `bots are skipped`
- `a public repo is the tenant principal`
- `an internal repo is the members group plus mapped collaborators`
- `an internal repo without a members group is unreadable`
- `an internal repo whose members group holds an active guest is unreadable`
- `a failed collaborators page, a 403 or a failed identity map is unreadable, never a partial list`
- `logs counts and a reason, never a login`

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/connectors test -- github-identities github-acl`
Expected: FAIL (modules not found)

- [ ] **Step 3: Implement both files and `GitConnector.readSourceAcl()` for GitHub.** The connector catches everything, so `readSourceAcl` never throws.

- [ ] **Step 4: Run them to verify they pass**

Run: same as Step 2
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/connectors/src/git/github-identities.ts packages/connectors/src/git/github-identities.test.ts packages/connectors/src/git/github-acl.ts packages/connectors/src/git/github-acl.test.ts packages/connectors/src/git/index.ts
git commit -m "feat(connectors): mirror GitHub repo read permissions"
```

### Task 8: Azure DevOps permission mirroring

**Files:**

- Create: `packages/connectors/src/git/azdo-acl.ts`, `packages/connectors/src/git/azdo-identities.ts`
- Modify: `packages/connectors/src/git/index.ts` (`readSourceAcl` for `host: "azure-devops"`)
- Test: `packages/connectors/src/git/azdo-acl.test.ts`, `packages/connectors/src/git/azdo-identities.test.ts`

**Interfaces:**

- Consumes: Task 2, Task 3 (`RepoInfo.projectId`, `repositoryId`), `userPrincipal`, `groupPrincipal`, `tenantPrincipal`, `AclReading`; Microsoft Graph through `createTokenProvider(env.microsoft)` and `graphEndpoints`.
- Produces:
  - `ADO_GIT_NAMESPACE_ID = "2e9eb7ed-3c0a-47d4-87c1-0ffdd275fd87"`, `ADO_GIT_READ_BIT = 2` (GenericRead; provisional until Task 10's live run)
  - `MAX_EXPANDED_DESCRIPTORS = 5_000`, `MAX_EXPANSION_DEPTH = 10`
  - `type ReadState = "allow" | "deny"`
  - `effectiveReadStates(acls: { token: string; inheritPermissions: boolean; aces: { descriptor: string; allow: number; deny: number }[] }[]): Map<string, ReadState>`: tokens ordered from the repo up (`repoV2/{p}/{r}`, `repoV2/{p}`, `repoV2`). For each descriptor, the most specific token that sets the Read bit decides; deny beats allow on the same token; a token with `inheritPermissions: false` stops the walk upward.
  - `interface AdoDirectory { subject(descriptor: string): Promise<{ kind: "aadUser" | "aadGroup" | "localGroup" | "servicePrincipal" | "other"; originId: string | null; everyone: boolean }>; members(descriptor: string): Promise<string[]>; entraGroupUsers(groupOid: string): Promise<string[]>; entitlements(): Promise<{ reposUserOids: ReadonlySet<string>; anyWithoutRepos: boolean }> }`
  - `createAdoDirectory(http: GitHttp, organization: string, graphUsers: (groupOid: string) => Promise<string[]>): AdoDirectory`
  - `readAzureDevOpsSourceAcl(input: { http: GitHttp; info: RepoInfo; organization: string; directory: AdoDirectory; tenantId: string | null; log: Logger }): Promise<AclReading>`

API calls (`api-version=7.1`, Graph and memberships `7.1-preview.1`):

- ACLs: `GET https://dev.azure.com/{org}/_apis/accesscontrollists/{ADO_GIT_NAMESPACE_ID}?token=<token>&includeExtendedInfo=false` for each of the three tokens. ACE descriptors are resolved to subject descriptors with `GET https://vssps.dev.azure.com/{org}/_apis/identities?descriptors=<…>`.
- Subjects: `GET https://vssps.dev.azure.com/{org}/_apis/graph/subjects/{subjectDescriptor}` (`origin`, `originId`, `subjectKind`). `aad` users and groups carry their Entra object id as `originId`. A group whose `domain` names the project or collection "Valid Users" group is `everyone: true`.
- Members: `GET https://vssps.dev.azure.com/{org}/_apis/graph/Memberships/{subjectDescriptor}?direction=down`.
- Entitlements: `GET https://vsaex.dev.azure.com/{org}/_apis/userentitlements` (continuation token) and `GET .../_apis/groupentitlements`. A license (`accessLevel.accountLicenseType`) of `stakeholder` or `none` means no Azure Repos. A group entitlement whose rule grants `stakeholder` also sets `anyWithoutRepos`.
- Entra group users (expansion path only): Microsoft Graph `GET /groups/{oid}/transitiveMembers/microsoft.graph.user?$select=id`, every page, through the `MS_*` token provider.

Algorithm:

1. A disabled repo is `unreadable("repoDisabled")`. A public project is `[tenantPrincipal(tenantId)]` (`noTenant` without one).
2. `effectiveReadStates` over the three ACLs.
3. **Plain path** (no `deny` state, and `entitlements().anyWithoutRepos` is false): each `allow` descriptor becomes a principal. An `aadUser` is `user:<originId>`; an `aadGroup` is `group:<originId>`. A `localGroup` is expanded through `members` recursively (cycle-safe), collecting `aadUser` and `aadGroup` members as principals and recursing into nested local groups. Local groups are never stored. Service principals are skipped. An `everyone` group, `other`, a missing `originId`, depth past `MAX_EXPANSION_DEPTH` or more than `MAX_EXPANDED_DESCRIPTORS` is `unreadable` (`everyoneGroup`, `unmappableSubject`, `expansionLimit`).
4. **Expansion path** (any `deny`, or `anyWithoutRepos`): expand every `allow` descriptor all the way to user oids (local groups through `members`, Entra groups through `entraGroupUsers`). Expand every `deny` descriptor the same way. The result is allowed users − denied users, kept only if in `reposUserOids`, as `user:` principals only. Any failure or limit in either expansion is `unreadable("denyUnresolved")` (spec: "If that can't be fully resolved, the repo gets zero entries").
5. Any thrown error is `unreadable` with a reason code, as in Task 7. One `git.acl.read` log line with `path: "plain" | "expansion"`, counts and the reason.

- [ ] **Step 1: Write the failing tests** (hand-written ACL, identity, Graph-subject, membership, entitlement and Microsoft Graph bodies)

`azdo-identities.test.ts`: `resolves ACE descriptors to subjects with their Entra object ids`, `pages entitlements and flags stakeholders and stakeholder group rules`.

`azdo-acl.test.ts`:

- `the most specific token decides, deny beats allow on one token, and a non-inheriting token stops the walk` (unit cases on `effectiveReadStates`)
- `an Entra group granted at the project level is stored as its group principal`
- `an ADO-local group is expanded into Entra users and groups and never stored`
- `nested local groups with a cycle terminate`
- `a deny on a user inside an allowed Entra group removes exactly that user`
- `a deny on a local group removes all its expanded members`
- `a deny that can't be fully expanded makes the repo unreadable`
- `with any stakeholder in the organization, groups are expanded and stakeholders dropped`
- `an everyone group, an unmappable subject or the expansion limit is unreadable`
- `a disabled repo is unreadable and a public project is the tenant principal`
- `a failed ACL read is unreadable, never a partial list`

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/connectors test -- azdo-acl azdo-identities`
Expected: FAIL (modules not found)

- [ ] **Step 3: Implement both files and `readSourceAcl()` for Azure DevOps**

- [ ] **Step 4: Run them to verify they pass**

Run: `pnpm --filter @rag/connectors test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/connectors/src/git/azdo-acl.ts packages/connectors/src/git/azdo-acl.test.ts packages/connectors/src/git/azdo-identities.ts packages/connectors/src/git/azdo-identities.test.ts packages/connectors/src/git/index.ts
git commit -m "feat(connectors): mirror Azure DevOps repo read permissions with deny expansion"
```

### Task 9: Git sources are always in `source_acl` mode

**Files:**

- Modify: `packages/services/src/sources.ts` (`createSource`), `packages/services/src/source-acl.ts` (`setSourceAcl`), `packages/services/src/labels.ts` (`setSourceSensitivityLabel`)
- Test: `packages/services/src/sources.git.test.ts`, add cases to `packages/services/src/source-acl.test.ts`

**Interfaces:**

- Consumes: Plan 3's `createSource(deps, scope, { kind, name, config, sourceAcl })`, `setSourceAcl(deps, scope, { sourceId, enabled, actor })`, `SourceAclUnavailableError`; `GitSourceConfigSchema` from `@rag/core` (Task 2).
- Produces: no new exports. Refusals, each before any write:
  - `createSource` with `kind: "git"` and `sourceAcl !== true` → `ValidationError("a git source must be created with sourceAcl: true")`. Its `config` is parsed with `GitSourceConfigSchema` first (a `ValidationError` naming the field, not the value).
  - `setSourceAcl` with `enabled: false` on a `git` source → `ValidationError("a git source cannot turn its source access list off")`.
  - `setSourceSensitivityLabel` with `labelSource: "file-required"` on a `git` source → `ValidationError("git files carry no sensitivity label; use declared or file")` (spec §4, "Unlabelled code").

- [ ] **Step 1: Write the failing tests**

`sources.git.test.ts`: `a git source cannot exist outside source_acl mode` (create without `sourceAcl` refused; create with it inserts in the mode and enqueues the refresh), `a git source's config is validated by host`, `a git source refuses file-required labels`. `source-acl.test.ts`: `disabling the source access list on a git source is refused, changing nothing`.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/services test -- sources.git source-acl`
Expected: FAIL (the git source is created without the mode)

- [ ] **Step 3: Add the three refusals**

- [ ] **Step 4: Run them to verify they pass**

Run: `pnpm -r build && pnpm --filter @rag/services test && pnpm --filter @rag/api test -- sources source-acl`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/services/src/sources.ts packages/services/src/sources.git.test.ts packages/services/src/source-acl.ts packages/services/src/source-acl.test.ts packages/services/src/labels.ts
git commit -m "feat(services): git sources are always in source_acl mode"
```

### Task 10: The git permission fidelity suite (release gate for the code tools)

**Files:**

- Create: `tests/e2e/src/fakes/fake-git-hosts.ts`, `tests/e2e/src/helpers/git-acl-fidelity.ts`, `tests/e2e/src/helpers/git-acl-fidelity-live.ts`
- Modify: `tests/e2e/package.json` (add `"@rag/graph": "workspace:*"`), `pnpm-lock.yaml`
- Test: `tests/e2e/src/specs/git-acl-fidelity.spec.ts`

**Interfaces:**

- Consumes: Tasks 1–9; Plan 3's `refreshWholeSourceAcl` through `handleRefreshAcls`; `createGraphStore` (`@rag/graph`); `resolveAuthorizationScope` (`@rag/services`); `buildTestApi`, `buildTestMcp`, `runOneIngestion`, `openTestDb`, `truncateAll`, `ensureTestLabel`; `signInternalScopeToken`; `FakeGenerator`, `FakeObjectStore`.
- Produces:
  - `createFakeGitHosts(init): { fetch: typeof fetch; revokeDirectGrant(): void; failCollaborators(repo: string): void }`. It answers GitHub REST, SCIM and GraphQL, Azure DevOps REST and Graph, and Microsoft Graph `transitiveMembers` and `transitiveMemberOf`, in their documented shapes (hand-written, as `fake-m365-tenant.ts` is).
  - `GIT_ACL_CASES = ["directGrant", "teamGrant", "orgBasePermission", "internalRepo", "unmappedUser", "azdoDenyEntry", "failedRead"] as const` and `INITIAL_READERS: Record<GitAclCase, readonly Identity[]>` over identities `alice`, `bob`, `carol`, `outsider`
  - `interface GitAclFidelityTarget` (the same role as `AclFidelityTarget`: `mode`, `tenantId`, `oids`, `sourceConfigs: Record<GitAclCase, Record<string, unknown>>`, `query`, `groupResolver`, `env: GitConnectorEnv`, `revokeDirectGrant()`)

The contract (each case is one repo, one source, each holding two files that share the query text):

| Case                | Host setup                                                                                                           | Readers           |
| ------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `directGrant`       | private GitHub repo, Alice a direct collaborator                                                                     | alice             |
| `teamGrant`         | private repo, a team holding Bob                                                                                     | bob               |
| `orgBasePermission` | private repo, org base permission `read`; Alice, Bob, Carol org members                                              | alice, bob, carol |
| `internalRepo`      | internal repo; members group holds Alice, Bob, Carol; no guests                                                      | alice, bob, carol |
| `unmappedUser`      | private repo; collaborators Carol and a login with no SCIM identity                                                  | carol             |
| `azdoDenyEntry`     | Azure DevOps repo; project Contributors (local) holds Entra group G (Alice, Bob, Carol); a repo-level deny for Carol | alice, bob        |
| `failedRead`        | private repo whose collaborators call returns 500                                                                    | nobody            |

The outsider is a tenant member with no grants, in no group.

Setup follows `document-acl.spec.ts` and Plan 3's `source-acl.spec.ts`: real pg-boss in its own schema; each source created through `POST /sources` with `"sourceAcl": true`; ingested with `runOneIngestion` and the real `GitConnector` (`makeConnector` builds it with the fake's `fetch`); permissions written by calling `handleRefreshAcls` once per source. After ingestion, each document gets a small graph through `createGraphStore(db, { neverAllowLabels }).replaceDocumentGraph` (a `repo:` node and a `file:` node with a `contains` edge, each with evidence on that document).

Read paths observed per identity, as in `document-acl.spec.ts` plus the graph: `POST /search`, `POST /ask` (citations and generator context), `GET /documents/:id`, `GET /documents/:id/download`, MCP `get_document`, MCP `search_documents`, and the graph through `findNode` and `neighborhood` with the scope `resolveAuthorizationScope` returns for that caller's principal and the suite's group resolver.

- [ ] **Step 1: Write the tests** (each asserts the exact readable set for every identity on every path; each identity that sees nothing of a case is shown to read another case)

- `each identity reads exactly the repos the host lets it read` (`INITIAL_READERS`, every path)
- `before the first refresh, nobody scoped reads any repo, and the admin reads all`
- `a revoked grant stops being served after the next refresh` (`revokeDirectGrant`; refresh `directGrant`; Alice loses it on every path, graph included)
- `a failed read hides the repo from everyone scoped, and the refresh never fetched content` (the fake counts blob calls during the refresh: zero)
- `a static scoped token and a shared token read no git document but still read a source-mode document`
- `the graph never shows a node or citation that only an unreadable repo supports` (a `package:` node evidenced by `directGrant` and `teamGrant` documents: Alice sees only her citation, Bob only his, the outsider gets the missing-node result)

- [ ] **Step 2: Write the live target** (`git-acl-fidelity-live.ts`, `E2E_GIT_ACL_TARGET=live`)

It reads `E2E_GIT_ACL_LIVE_PLAN`, a JSON file (Zod-validated) naming one real repo per case, the identities' object ids and the query, and uses the deployment's own `GITHUB_*`, `AZURE_DEVOPS_ENABLED` and `MS_*` read credentials. Revocation uses a separate admin token from `E2E_GIT_ACL_ADMIN_TOKEN`, so the read app keeps no write permission. Its file comment says it is unverified until it has run, and that its first run also verifies the App permissions in this plan's §16 call 2 and `ADO_GIT_READ_BIT`.

- [ ] **Step 3: Run the suite**

Run: `pnpm -r build && E2E_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan06 E2E_SKIP_DOCKER_UP=1 pnpm --filter @rag/e2e test -- git-acl-fidelity source-acl document-acl`
Expected: PASS, 6 new tests, and Plan 3's and D-39's suites unchanged. A failure is a bug in Tasks 6–9 or Plan 3: fix it there, never in the test.

- [ ] **Step 4: Commit**

```bash
git add tests/e2e/package.json pnpm-lock.yaml tests/e2e/src/fakes/fake-git-hosts.ts tests/e2e/src/helpers/git-acl-fidelity.ts tests/e2e/src/helpers/git-acl-fidelity-live.ts tests/e2e/src/specs/git-acl-fidelity.spec.ts
git commit -m "test(e2e): git permission fidelity suite across search and graph reads"
```

### Task 11: Decision record and docs

**Files:**

- Modify: `docs/architecture/DECISIONS.md` (index row and `### D-49`), `docs/architecture/ARCHITECTURE.md` (connector list and the access-list section), `docs/reference/CONNECTORS.md` (a `## git` section after `## git-markdown`, and the summary table), `packages/connectors/README.md` (table row), `packages/connectors/AGENTS.md` (per-connector notes line)

- [ ] **Step 1: Write D-49, "Git connector: REST-only sync and mirrored repo permissions"**

Existing record format (Date, Decision, Why, Rejected, Consequences, Status `active`, Source: the spec path in `~/dev/graphrag` and this plan). Content:

- Decision: the `git` kind, one repo per source, always in `source_acl` mode; REST-only sync of the default branch through tree diffs; the inclusion rules; the code-document contract (`metadata.extra.git`); GitHub by visibility with EMU mapping; Azure DevOps by effective Read with local-group expansion, deny and stakeholder expansion; the four §16 calls above, marked provisional until the live suite passes.
- Rejected: cloning with the `git` binary (no `git` in the worker image, no disk between jobs); per-document access lists for code (Plan 3's reason); storing host-local groups; the SAML path first.
- Consequences: a revoked repo grant stops being served after the next `rag.refresh_acls` run; the code tools (Plan 7) stay off until `git-acl-fidelity` passes against the live target; `git-markdown` is unchanged.

`CONNECTORS.md` `## git`: the config fields, the env variables, the App and Azure DevOps permissions, sync behaviour (cursor, deltas, full-sync deletions, force-push restart), the inclusion rules, "Repo permissions" (the mapping tables from Tasks 7 and 8) and the code-document contract.

- [ ] **Step 2: Check the docs**

Run: `pnpm format:check`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add docs/architecture/DECISIONS.md docs/architecture/ARCHITECTURE.md docs/reference/CONNECTORS.md packages/connectors/README.md packages/connectors/AGENTS.md
git commit -m "docs: D-49 git connector with mirrored repo permissions"
```

---

## Interfaces Plan 7 builds on

- **Repo identity.** One repo is one source (`sources.kind = 'git'`). The source id is the repo's id everywhere a source id is taken (`requestedSourceIds`, a tool's `repo` argument). The readable slug is `GitDocumentFacts.repo` (`owner/name` or `organization/project/name`, lower-cased), the input to `repoKey(slug)`.
- **A code document** is a `documents` row of a `git` source with:
  - `external_id` and `title`: the repo-relative POSIX path, the input to `fileKey(repo, path)` and `symbolKey(repo, path, name)`;
  - `markdown`: the redacted file text, line for line with the blob, through Plan 5's verbatim route for the seven languages;
  - `metadata.extra.git`: `GitDocumentFacts` `{ schemaVersion: 1, host, repo, path, commitSha, blobSha, language, defaultBranch }`, read with `readGitDocumentFacts(metadata)` from `@rag/core`. `commitSha` is the commit at which this file's current content was ingested, so (path, line, commitSha) always reproduces a citation. `language` is `gitLanguageForPath(path)`, the same table as Plan 5's `/code-structure` `filename` rule; pass it as `language` to `/code-structure`;
  - `metadata.url`: the file at that commit on the host;
  - `acl_mode = 'source_acl'`: visibility comes from the source's mirrored list through `aclPredicate`, with nothing graph-specific.
- **Freshness.** `sources.last_synced_at` is the source's last completed sync. The default branch's tip at that sync is the `commit` of the `idle` cursor; a builder needing it decodes the cursor with `gitCursorCodec` (`@rag/connectors`), never by hand.
- **Change signal.** A file whose blob is unchanged is not re-listed, so its document, hash and `commitSha` stay as they were. Renames arrive as a deletion and a new document.

## Done when

- `~/dev/generic-rag-git-connector` on `feat/git-connector`: `pnpm -r build && TEST_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan06 pnpm -r --filter '!@rag/e2e' run test` passes, and the new live suites run rather than skip. Plus `pnpm typecheck`, `pnpm lint`, `pnpm format:check` and `node scripts/check-file-sizes.mjs`.
- `E2E_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_graph_plan06 E2E_SKIP_DOCKER_UP=1 pnpm e2e` passes, including `git-acl-fidelity`, `source-acl` and `document-acl`.
- `docker build -f apps/worker/Dockerfile -t rag-worker:git-check .` builds (the new `ignore` dependency installs under `--frozen-lockfile`).
- The migration number, its `when` and the D-number are checked against `origin/main` again immediately before merging.
- The handoff note says the live fidelity run (`E2E_GIT_ACL_TARGET=live`) has not run, and that Plan 7's code tools stay off until it passes (spec §14 step 4).
- No git source exists unless an admin creates one, so generic-rag's existing behavior is unchanged. No branch is pushed and no PR is opened without the owner's go-ahead.
