# Plan 4: MCP sign-in discovery — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Coding agents can discover how to sign in to generic-rag's MCP server as their user through Entra. Their tokens are checked for tenant, delegated scope or app role. Code tools get one function that admits only a caller with a verified Entra identity and returns that caller's own repo-permission scope.

**Architecture:** The OIDC provider in `@rag/core` pins the token's tenant when `OIDC_ALLOWED_TENANT_IDS` is set. It also records the token's Entra identity on the principal (`principal.oidc`: object id, tenant, user or app, scopes, app roles). The MCP HTTP transport serves RFC 9728 protected-resource metadata. On a missing or invalid token it answers 401 with a `WWW-Authenticate` `resource_metadata` and `scope` challenge, and on a token without the required scope or role it answers 403 `insufficient_scope`. It also binds each session to the caller who opened it. `resolveUserScope` in `@rag/services` is the code-tool identity rule. It refuses any caller without `principal.oidc`, which covers static tokens (admin or scoped), stdio and the web and Teams scope assertions, with an explicit `USER_IDENTITY_REQUIRED` error. For an OIDC caller it returns a scope whose ACL principals are that caller's own, even when the caller is an admin. If Task 1 finds that Azure Government lacks Entra's OAuth 2.1 profile, Task 10 runs as well: the MCP server serves its own static RFC 8414 authorization-server metadata that points at the Entra v2.0 endpoints in Azure Government. It changes nothing about which tokens are accepted.

**Launch clients (owner, 2026-12-30):**

- Claude Code
- VS Code / GitHub Copilot
- Copilot CLI
- custom headless agents, using app tokens with an app role and explicit repo grants

Task 9's runbook has a sign-in check for each client, and "Done when" requires all four to pass.

**Not in this plan:**

- The code tools themselves and their API routes (Plan 7). Plan 7 calls the identity rule from Task 7.
- `source_acl` mode and its admin entries (Plan 3).
- A separate principal kind for headless apps. An app-only token's object id resolves to `user:<service-principal-oid>` (Graph answers 404 for it, so it gets no groups and no `tenant:`), which is what an admin puts on a repo's access list through Plan 3's admin entries.
- An on-behalf-of exchange (spec §6: none, by owner decision; §15).
- `scp` and app-role checks on the HTTP API. The API gets tenant pinning only, through the shared provider. Spec §6 assigns the scope checks to the MCP server.
- Dynamic client registration and Client ID Metadata Documents. Entra publishes no registration endpoint, and CIMD is in preview on the global cloud only. Agents use a pre-registered client ID.
- Proxying Entra's authorize or token endpoints. Task 10 serves a metadata document only, and authorization codes and tokens never pass through generic-rag. If Task 1's gate shows that a metadata document alone can't work, that goes back to the owner.

**Tech Stack:** TypeScript ^5.7, Node ≥22.12, pnpm 9.12, Vitest 4.1, Express 5.3, `@modelcontextprotocol/sdk` ^1.32.2, `jose` ^6.3 (core only), zod ^4.6.

**Spec:** `docs/superpowers/specs/2026-12-28-graphrag-design.md` (§2 "Who sees which repo", §4, §6 item 4 "How callers authenticate", §10, §14 step 1, §15, §16). Plan index: `docs/superpowers/plans/2026-12-28-graphrag-plan-index.md`.

**External sources this plan relies on:**

- MCP authorization, 2025-11-25: https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization. It covers protected-resource metadata, the `WWW-Authenticate` hint with `scope`, 401 for an invalid or expired token, 403 `insufficient_scope`, the client's RFC 8707 `resource` parameter, and clients refusing an authorization server whose metadata lacks `code_challenge_methods_supported`.
- "Secure a Model Context Protocol server with Microsoft Entra ID": https://learn.microsoft.com/entra/agent-id/secure-mcp-server-with-entra-id. It covers:
  - setting the Application ID URI to the MCP endpoint URL;
  - `authorization_servers` set to `…/<tenant>/oauth21/2026-08`;
  - `scopes_supported` built as App ID URI plus `/` plus the short scope;
  - in a v2 access token, `aud` is the client-ID GUID and `scp` holds short names;
  - 401 when there is no token, 403 when the token lacks the scope or role.
- "OAuth and OpenID Connect protocol versions": https://learn.microsoft.com/entra/identity-platform/oauth-oidc-protocol-versions. The 2026-08 profile is documented for `login.microsoftonline.com`, and sovereign clouds are referred to "National clouds", which does not list the profile. Its metadata adds `code_challenge_methods_supported`.
- "Verify scopes and app roles" and "Tutorial: build and secure an ASP.NET Core web API": https://learn.microsoft.com/entra/identity-platform/scenario-protected-web-api-verification-scope-app-roles. App-only tokens carry `roles` and no `scp`, and `idtyp` decides when present. A token with neither claim isn't to be honored.
- Claude Code accepts a pre-registered client: `claude mcp add --transport http --client-id <id> --callback-port <port> <name> <url>` (https://code.claude.com/docs/en/mcp, "Use pre-configured OAuth credentials"). Microsoft states that VS Code and the GitHub Copilot CLI ship with a pre-registered Entra app, and that other clients need a client ID (https://learn.microsoft.com/power-bi/developer/mcp/remote-mcp-server-external-clients).
- Sources for Task 10 (the metadata proxy):
  - RFC 8414 "OAuth 2.0 Authorization Server Metadata", https://www.rfc-editor.org/rfc/rfc8414:
    - §2 lists the fields. `issuer`, `authorization_endpoint`, `token_endpoint` and `response_types_supported` are REQUIRED; `grant_types_supported`, `scopes_supported`, `token_endpoint_auth_methods_supported` and `code_challenge_methods_supported` are OPTIONAL.
    - §3 and §3.1: for an issuer with no path, the document is served at `/.well-known/oauth-authorization-server`.
    - §3.3: the `issuer` in the document MUST be identical to the issuer the client used to build the metadata URL, or the client MUST NOT use it.
  - MCP authorization 2025-11-25, "Authorization Server Metadata Discovery":
    - For an issuer with no path, clients MUST try `/.well-known/oauth-authorization-server` and then `/.well-known/openid-configuration`.
    - Under "Authorization Code Protection", if `code_challenge_methods_supported` is absent the client MUST refuse to proceed.
    - Under "Resource Parameter Implementation", clients MUST send `resource` in both the authorization request and the token request.
  - Entra's v2.0 authorization code flow accepts PKCE `code_challenge_method=S256`: https://learn.microsoft.com/entra/identity-platform/v2-oauth2-auth-code-flow.
  - Entra's error-code reference lists `AADSTS901002: The 'resource' request parameter isn't supported.`: https://learn.microsoft.com/entra/identity-platform/reference-error-codes. This is why Task 1 has a gate before Task 10.
  - RFC 9207 "Authorization Server Issuer Identification", https://www.rfc-editor.org/rfc/rfc9207 §2.4: a client that supports it compares any `iss` in the authorization response with the issuer it sent the request to.

## Global Constraints

- **Baseline and worktree.** The baseline is generic-rag `origin/main`. Another session holds `~/dev/generic-rag`, so never check out, stage or edit there. Create the worktree with `git -C ~/dev/generic-rag worktree add ../generic-rag-mcp-signin -b feat/mcp-signin origin/main`. Every generic-rag path below is relative to `~/dev/generic-rag-mcp-signin`. On a fresh worktree run `pnpm install && pnpm -r build` before any test.
- **No migration and no database.** This plan adds no table and no migration, and its tests need no Postgres. If a change turns out to need one, stop and re-plan. When a migration is added: `packages/db/src/migration-guard.test.ts` requires contiguous numbers (tag = idx + 1); take the next number after the base branch's journal tail, with a `when` strictly greater than the tail's; whichever branch merges second rebases and renumbers; never use a newly added enum value in the same migration batch. Its test database would be `postgres://rag:rag@localhost:5432/rag_graph_plan04`.
- **No network calls to Entra in tests.** JWT tests mint tokens with `jose` against a local key pair passed to `OidcAuthProvider` as its `getKey`, exactly as `packages/core/src/oidc-auth.test.ts` does. MCP transport tests use a stub `AuthProvider` that maps fixed credential strings to principals. The Graph `GroupResolver` is a fake that returns `CallerDirectoryFacts`.
- **Existing behavior is unchanged unless a new variable is set.** With `OIDC_ALLOWED_TENANT_IDS`, `MCP_RESOURCE_URL`, `MCP_AUTHORIZATION_SERVER`, `MCP_REQUIRED_SCOPES`, `MCP_REQUIRED_APP_ROLES`, `MCP_PROXY_AUTHORIZATION_ENDPOINT` and `MCP_PROXY_TOKEN_ENDPOINT` unset, every existing test passes unmodified, and the API and MCP accept and refuse exactly the same credentials as today.
- **Fail closed.** A token that can't be classified (no GUID `oid` or `tid`, or neither `scp` nor `roles`) is refused whenever tenant pinning is on. A forbidden session is indistinguishable from a missing one (404 "Session not found"). Code tools never fall back to an admin scope, and never return an empty result where the caller has no identity.
- **`@rag/core` stays IdP-neutral in naming.** Entra-specific claim names (`tid`, `scp`, `roles`, `idtyp`) are read in one function, `oidcTokenIdentity` (Task 2). That function's comment names Microsoft identity platform v2 access tokens, as `oidcClientId` already does for `appid`.
- **800-line cap per source file** (pre-commit hook). Watch these files, which start near the cap:
  - `packages/core/src/config-schema.ts` (770 lines): add at most 3 lines; new schema goes in a new file;
  - `packages/core/src/config.ts` (703 lines);
  - `apps/mcp/src/transports/http.ts` (452 lines).
- **Tests are colocated** (`foo.ts` → `foo.test.ts`). Run one with `pnpm --filter @rag/<pkg> test -- <name>`.
- **Every "can call" assertion is paired with an identity that is refused** (`packages/db/AGENTS.md` convention, applied here to sign-in and the identity rule).
- **Log via pino, never `console.*`.** Don't create or edit lint or formatter configs (a hook blocks them).
- **Commits:** conventional format (`feat(core):`, `feat(mcp):`, `test:`, `docs:`), staging files by name. No attribution lines in commit messages.
- **Highest-care area.** Root `AGENTS.md`: "Auth, access control and the sensitivity-label gate are highest care. Any change that admits on one path admits everywhere." Each task's reviewer checks admit paths first.

## Review Focus

1. **A leaked session id is replayed with a different user's valid token.** The server must treat the session as missing (404) and must not act as the first user. Test: Task 6, `a session refuses a request carrying another caller's token`.
2. **An app in the tenant gets a client-credentials token for our audience without any app role.** Entra issues one when the API defines no role or doesn't require assignment. Such a token must never open a session. Tests: Task 4, `an app token without a required role is not permitted`; Task 5, `an app token without a required role gets 403; with the role it initializes`.
3. **An admin user (one holding an `OIDC_ADMIN_CLAIMS` value) calls a code tool.** The caller sees only the repos the git host lets them read (spec §2), never the admin bypass. Test: Task 7, `an admin user gets their own principals, not the admin bypass`.
4. **A static admin token, or stdio, calls a code tool.** The caller gets the explicit "no user identity" error, never an empty result (spec §6). Test: Task 7, `static tokens, stdio and scope assertions are refused with USER_IDENTITY_REQUIRED`.
5. **A token from another tenant arrives with the right audience** (a multi-tenant app registration, or a guest's home-tenant token). It must be refused with 401. Test: Task 2, `a token from another tenant is refused`.
6. **The metadata proxy (Task 10, only if it runs) is mistaken for an issuer, or pointed at a different identity provider.** The OIDC issuer, audience and keys must stay Entra's. A token whose `iss` is the proxy's issuer must be refused. The proxy may only name endpoints on the host that issues the tokens we accept. Tests: Task 10, `a token whose iss is the proxy issuer is refused` and `proxy endpoints on a different host than OIDC_ISSUER fail startup`.

---

### Task 1: Verify Entra's OAuth 2.1 profile on Azure Government (verification, no code)

Spec §16 leaves this to the builder. Microsoft documents the `oauth21/2026-08` profile only for `login.microsoftonline.com`. MCP clients refuse an authorization server whose metadata lacks `code_challenge_methods_supported` (MCP authorization, "PKCE"). The v2.0 metadata doesn't advertise it. So the profile's availability on `login.microsoftonline.us` decides whether user sign-in works at all in the target boundary.

**Files:** none (the result goes into Task 9's runbook section)

- [ ] **Step 1: Fetch the profile's metadata from inside the boundary** (any host with egress to Entra; this is not a test)

Run, with the deployment's tenant ID:

```bash
curl -s https://login.microsoftonline.us/<tenant-id>/oauth21/2026-08/.well-known/openid-configuration
curl -s https://login.microsoftonline.us/.well-known/oauth-authorization-server/<tenant-id>/oauth21/2026-08
```

Expected for "available":

- both return HTTP 200 with the same JSON;
- `issuer` equals `https://login.microsoftonline.us/<tenant-id>/oauth21/2026-08`;
- `code_challenge_methods_supported` contains `S256`;
- `authorization_endpoint` and `token_endpoint` are on `login.microsoftonline.us`.

- [ ] **Step 2: Record the outcome and act on it**

- **Available:** Task 8 derives `MCP_AUTHORIZATION_SERVER` as `<authorityHost>/<tenantId>/oauth21/2026-08`. Carry on, and skip Task 10.
- **Not available:** advertising the `/v2.0` issuer directly would make spec-compliant clients refuse to sign in, because its metadata lacks `code_challenge_methods_supported`. The owner chose the metadata proxy (Task 10). Run Step 3 before starting Task 10. Tasks 2–9 don't depend on this answer.

- [ ] **Step 3 (only if the profile isn't available): Gate for the metadata proxy**

Every MCP client MUST send `resource` on both the authorization request and the token request. Entra documents `AADSTS901002: The 'resource' request parameter isn't supported`. A metadata document can't strip a parameter, so check this before building Task 10.

From inside the boundary, register a throwaway public client in the tenant with redirect `http://localhost:8765/callback`, preauthorized for the API's `mcp.access` scope.

1. Open this URL in a browser and sign in, using a fresh PKCE verifier and challenge:

   `https://login.microsoftonline.us/<tenant-id>/oauth2/v2.0/authorize?client_id=<test-client>&response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A8765%2Fcallback&scope=<AppIDURI>%2Fmcp.access%20offline_access&code_challenge=<challenge>&code_challenge_method=S256&resource=<url-encoded MCP_RESOURCE_URL>&state=t1`

2. Redeem the code:

   ```bash
   curl -s https://login.microsoftonline.us/<tenant-id>/oauth2/v2.0/token \
     --data-urlencode grant_type=authorization_code --data-urlencode client_id=<test-client> \
     --data-urlencode code=<code> --data-urlencode code_verifier=<verifier> \
     --data-urlencode redirect_uri=http://localhost:8765/callback \
     --data-urlencode "scope=<AppIDURI>/mcp.access offline_access" \
     --data-urlencode resource=<MCP_RESOURCE_URL>
   ```

Expected for "proxy viable":

- Step 1 redirects to the callback with a `code` and no AADSTS901002 error.
- Step 2 returns an access token whose `aud` is the API's client ID, whose `scp` contains `mcp.access`, and whose `iss` is `https://login.microsoftonline.us/<tenant-id>/v2.0`.
- Note whether step 1's redirect carries an `iss` parameter. Record its value in the runbook. Under RFC 9207, a client that checks it will see Entra's issuer instead of the proxy's and may reject the sign-in. The client checks in Task 9 show whether that happens.

**If either request fails with AADSTS901002:** don't build Task 10, and report to the owner. A metadata document alone can't sign anyone in. The remaining options are:

- proxying the authorize and token endpoints to strip `resource`, which means codes and tokens pass through generic-rag (a new trust surface this plan rules out);
- waiting for the profile.

Delete the throwaway client registration afterwards.

### Task 2: Tenant pinning and the token's Entra identity

**Files:**

- Modify: `packages/core/src/access-control.ts` (the `OidcIdentity` type; `PrincipalIdentity.oidc`)
- Modify: `packages/core/src/oidc-auth.ts`
- Modify: `packages/core/src/config.ts` (`buildAuthConfig`: parse `OIDC_ALLOWED_TENANT_IDS`, and add it to the "set without OIDC" list)
- Modify: `env.example` (OIDC section)
- Test: `packages/core/src/oidc-auth.test.ts`, `packages/core/src/config.mcp-signin.test.ts` (new)

**Interfaces:**

- Produces:
  - `interface OidcIdentity { objectId: string; tenantId: string; type: "user" | "app"; scopes: readonly string[]; appRoles: readonly string[] }`, in `access-control.ts` and exported from `@rag/core`. `objectId` and `tenantId` are lower-cased GUIDs.
  - `PrincipalIdentity.oidc?: OidcIdentity`. It is set only by `OidcAuthProvider`, from a verified token, on both principal kinds. Like `consumerId`, it never affects the retrieval scope.
  - `OidcConfig.allowedTenantIds?: string[]` (zod `z.array(z.guid())`, optional)
  - `oidcTokenIdentity(payload: JWTPayload): OidcIdentity | undefined`, exported from `oidc-auth.ts`
  - The env var `OIDC_ALLOWED_TENANT_IDS`: a JSON array or a comma-separated list, parsed with the existing `parseClaimList`.

`oidcTokenIdentity` rules:

- Returns `undefined` unless both `oid` and `tid` are GUID strings.
- `scopes` is `scp` split on spaces when `scp` is a string, else `[]`.
- `appRoles` is the string entries of `roles` when it is an array, else `[]`.
- `type`:
  - `idtyp` of `"app"` or `"user"` decides;
  - otherwise a non-empty `scopes` means `"user"`, else a non-empty `appRoles` means `"app"`;
  - otherwise the result is `undefined`, because a token with neither claim isn't to be honored.

`authenticate`, after `jwtVerify` succeeds:

- When `allowedTenantIds` is set, it returns `null` unless `oidcTokenIdentity` is defined and its `tenantId` is in the list (case-insensitive).
- The returned principal carries `oidc` whenever `oidcTokenIdentity` is defined, whether or not tenants are pinned.

- [ ] **Step 1: Write the failing tests**

In `oidc-auth.test.ts`, reuse the file's `mint` and local `getKey`. `T1` and `T2` are GUID constants, and `OID` is a GUID in upper case.

```ts
it("a delegated token carries its user identity and scopes", async () => {
  const p = await new OidcAuthProvider(baseConfig, getKey).authenticate(
    await mint({ oid: OID, tid: T1, scp: "mcp.access other" }),
  );
  expect(p?.oidc).toEqual({
    objectId: OID.toLowerCase(),
    tenantId: T1,
    type: "user",
    scopes: ["mcp.access", "other"],
    appRoles: [],
  });
});
it("an app-only token is typed app from its roles", async () => {
  const p = await new OidcAuthProvider(baseConfig, getKey).authenticate(
    await mint({ oid: OID, tid: T1, roles: ["Mcp.Access"] }),
  );
  expect(p?.oidc).toMatchObject({
    type: "app",
    scopes: [],
    appRoles: ["Mcp.Access"],
  });
});
it("idtyp decides the type when present", async () => {
  const p = await new OidcAuthProvider(baseConfig, getKey).authenticate(
    await mint({
      oid: OID,
      tid: T1,
      idtyp: "app",
      roles: ["Mcp.Access"],
      scp: "x",
    }),
  );
  expect(p?.oidc?.type).toBe("app");
});
it("a token from another tenant is refused", async () => {
  const pinned = new OidcAuthProvider(
    { ...baseConfig, allowedTenantIds: [T1] },
    getKey,
  );
  await expect(
    pinned.authenticate(await mint({ oid: OID, tid: T2, scp: "mcp.access" })),
  ).resolves.toBeNull();
  await expect(
    pinned.authenticate(
      await mint({ oid: OID, tid: T1.toUpperCase(), scp: "mcp.access" }),
    ),
  ).resolves.not.toBeNull();
});
it("with tenant pinning, a token without oid, tid, or any scp or roles is refused", async () => {
  const pinned = new OidcAuthProvider(
    { ...baseConfig, allowedTenantIds: [T1] },
    getKey,
  );
  for (const claims of [
    { tid: T1, scp: "a" },
    { oid: OID, scp: "a" },
    { oid: OID, tid: T1 },
    { oid: "not-a-guid", tid: T1, scp: "a" },
  ]) {
    await expect(pinned.authenticate(await mint(claims))).resolves.toBeNull();
  }
});
it("without tenant pinning, a token without tid authenticates exactly as before", async () => {
  const p = await new OidcAuthProvider(baseConfig, getKey).authenticate(
    await mint({ groups: ["group-tax"], oid: OID }),
  );
  expect(p).not.toHaveProperty("oidc");
  expect(p).toMatchObject({ kind: "scoped", allowedSourceIds: ["src-tax"] });
});
```

`config.mcp-signin.test.ts` builds its env the way `config.acl.test.ts` does. It holds these tests:

- `OIDC_ALLOWED_TENANT_IDS parses a list of GUIDs into auth.oidc.allowedTenantIds`, in both the CSV and the JSON form;
- `a non-GUID tenant id fails startup`;
- `OIDC_ALLOWED_TENANT_IDS without OIDC fails startup`.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/core test -- oidc-auth config.mcp-signin`
Expected: FAIL (`oidc` undefined; `allowedTenantIds` not recognized)

- [ ] **Step 3: Implement it.** Write `oidcTokenIdentity` and the tenant check in `oidc-auth.ts`, the type in `access-control.ts`, and the parsing in `config.ts`. Then document `OIDC_ALLOWED_TENANT_IDS` in `env.example` under the OIDC block. Say there that with it set, every OIDC token must carry a GUID `oid` and `tid` and at least one of `scp` or `roles`, on both the API and MCP.

- [ ] **Step 4: Run the package's tests to verify they pass**

Run: `pnpm --filter @rag/core test && pnpm --filter @rag/core typecheck`
Expected: PASS, including every pre-existing `oidc-auth` test unmodified

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/access-control.ts packages/core/src/oidc-auth.ts packages/core/src/oidc-auth.test.ts packages/core/src/config.ts packages/core/src/config.mcp-signin.test.ts env.example
git commit -m "feat(core): pin OIDC tenants and record the token's Entra identity"
```

### Task 3: MCP sign-in configuration

**Files:**

- Create: `packages/core/src/mcp-signin-config.ts`
- Modify: `packages/core/src/config-schema.ts` (one import, one `signIn` line in the `mcp` object), `packages/core/src/config.ts` (the `mcp` block calls `parseMcpSignIn`), `packages/core/src/index.ts` (export), `env.example` (MCP section)
- Test: `packages/core/src/mcp-signin-config.test.ts`, `packages/core/src/config.mcp-signin.test.ts`

**Interfaces:**

- Consumes: Task 2 (`OidcConfig.allowedTenantIds`).
- Produces:
  - `McpSignInSchema` (zod) and `type McpSignIn = { resourceUrl: string | null; authorizationServer: string | null; requiredScopes: string[]; requiredAppRoles: string[] }`
  - `type ActiveMcpSignIn = McpSignIn & { resourceUrl: string; authorizationServer: string }`
  - `isSignInAdvertised(s: McpSignIn): s is ActiveMcpSignIn`
  - `parseMcpSignIn(env: NodeJS.ProcessEnv, oidc: { allowedTenantIds?: readonly string[] } | undefined): McpSignIn`
  - `config.mcp.signIn: McpSignIn`. The schema default is `{ resourceUrl: null, authorizationServer: null, requiredScopes: [], requiredAppRoles: [] }`.

Env, with each rule failing at startup through an `Error` that names the variable:

| Variable                   | Meaning                                                                            | Rule                                                                                                                                                                             |
| -------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MCP_RESOURCE_URL`         | Canonical MCP endpoint URL; also the Entra Application ID URI (Microsoft guidance) | `https:`, non-empty path, no trailing `/`, no query or fragment. Requires `MCP_AUTHORIZATION_SERVER`, a non-empty `MCP_REQUIRED_SCOPES`, and OIDC with `OIDC_ALLOWED_TENANT_IDS` |
| `MCP_AUTHORIZATION_SERVER` | Issuer identifier for `authorization_servers` (Task 1)                             | `https:`, no query or fragment, no `/.well-known/` segment. Only with `MCP_RESOURCE_URL`                                                                                         |
| `MCP_REQUIRED_SCOPES`      | Short delegated scope names (the `scp` values, e.g. `mcp.access`)                  | CSV or JSON array; each value non-empty with no whitespace and no `/`. Requires OIDC with `OIDC_ALLOWED_TENANT_IDS`                                                              |
| `MCP_REQUIRED_APP_ROLES`   | App-role values an app-only token must carry one of                                | Same list format and the same requirement. Optional even when scopes are set: unset means app-only tokens are refused                                                            |

The permission check (Task 4) is active when either list is non-empty, whether or not discovery is advertised.

- [ ] **Step 1: Write the failing tests** in `mcp-signin-config.test.ts`

```ts
const PINNED = { allowedTenantIds: [T1] };
const FULL = {
  MCP_RESOURCE_URL: "https://mcp.example.us/mcp",
  MCP_AUTHORIZATION_SERVER: `https://login.microsoftonline.us/${T1}/oauth21/2026-08`,
  MCP_REQUIRED_SCOPES: "mcp.access",
};
it("is off with no variables", () => {
  expect(parseMcpSignIn({}, undefined)).toEqual({
    resourceUrl: null,
    authorizationServer: null,
    requiredScopes: [],
    requiredAppRoles: [],
  });
});
it("parses a full sign-in configuration", () => {
  expect(
    parseMcpSignIn({ ...FULL, MCP_REQUIRED_APP_ROLES: "Mcp.Access" }, PINNED),
  ).toEqual({
    resourceUrl: "https://mcp.example.us/mcp",
    authorizationServer: FULL.MCP_AUTHORIZATION_SERVER,
    requiredScopes: ["mcp.access"],
    requiredAppRoles: ["Mcp.Access"],
  });
});
it.each([
  ["http resource", { ...FULL, MCP_RESOURCE_URL: "http://mcp.example.us/mcp" }],
  [
    "trailing slash",
    { ...FULL, MCP_RESOURCE_URL: "https://mcp.example.us/mcp/" },
  ],
  ["no path", { ...FULL, MCP_RESOURCE_URL: "https://mcp.example.us" }],
  ["query", { ...FULL, MCP_RESOURCE_URL: "https://mcp.example.us/mcp?x=1" }],
  ["no authorization server", { ...FULL, MCP_AUTHORIZATION_SERVER: "" }],
  [
    "well-known authorization server",
    {
      ...FULL,
      MCP_AUTHORIZATION_SERVER: `${FULL.MCP_AUTHORIZATION_SERVER}/.well-known/openid-configuration`,
    },
  ],
  ["no scopes", { ...FULL, MCP_REQUIRED_SCOPES: "" }],
  [
    "full scope URI",
    { ...FULL, MCP_REQUIRED_SCOPES: "https://mcp.example.us/mcp/mcp.access" },
  ],
  [
    "authorization server alone",
    { MCP_AUTHORIZATION_SERVER: FULL.MCP_AUTHORIZATION_SERVER },
  ],
])("refuses %s", (_name, env) => {
  expect(() => parseMcpSignIn(env, PINNED)).toThrow(/MCP_/);
});
it("requires OIDC with pinned tenants for any MCP sign-in variable", () => {
  expect(() => parseMcpSignIn(FULL, undefined)).toThrow(
    /OIDC_ALLOWED_TENANT_IDS/,
  );
  expect(() =>
    parseMcpSignIn({ MCP_REQUIRED_SCOPES: "mcp.access" }, {}),
  ).toThrow(/OIDC_ALLOWED_TENANT_IDS/);
  expect(() =>
    parseMcpSignIn({ MCP_REQUIRED_APP_ROLES: "Mcp.Access" }, {}),
  ).toThrow(/OIDC_ALLOWED_TENANT_IDS/);
});
```

`config.mcp-signin.test.ts` adds `loadConfig exposes mcp.signIn` (full env gives the parsed object; an env with no MCP sign-in variables gives the default).

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/core test -- mcp-signin-config config.mcp-signin`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement `mcp-signin-config.ts` and wire it into `config-schema.ts` and `config.ts`.** In `env.example`, document the four variables under "MCP Server", with an Azure Government example in the style of the existing Entra example. Note that Task 1 decides the authorization server, and that `MCP_RESOURCE_URL` must equal the Application ID URI.

- [ ] **Step 4: Run them to verify they pass, and check the file caps**

Run: `pnpm --filter @rag/core test && pnpm --filter @rag/core typecheck && wc -l packages/core/src/config-schema.ts packages/core/src/config.ts`
Expected: PASS; both files under 800 lines

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/mcp-signin-config.ts packages/core/src/mcp-signin-config.test.ts packages/core/src/config-schema.ts packages/core/src/config.ts packages/core/src/config.mcp-signin.test.ts packages/core/src/index.ts env.example
git commit -m "feat(core): MCP sign-in configuration"
```

### Task 4: Protected-resource metadata, the challenge and the permission check

**Files:**

- Create: `apps/mcp/src/transports/signin.ts`
- Test: `apps/mcp/src/transports/signin.test.ts`

**Interfaces:**

- Consumes: Task 2 (`Principal`, `OidcIdentity`); Task 3 (`McpSignIn`, `ActiveMcpSignIn`).
- Produces (all pure):
  - `metadataPaths(s: ActiveMcpSignIn): [root: string, pathSuffixed: string]`. These are `/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource` followed by the resource URL's path, for example `/.well-known/oauth-protected-resource/mcp`. The MCP spec has clients try the path-suffixed URL first and then the root; Microsoft's example uses the root, so both are served.
  - `metadataUrl(s: ActiveMcpSignIn): string`: the resource URL's origin plus the path-suffixed path. This exact RFC 9728 §3.1 location is the one advertised in the header.
  - `protectedResourceMetadata(s: ActiveMcpSignIn): { resource: string; authorization_servers: [string]; scopes_supported: string[]; bearer_methods_supported: ["header"] }`. `scopes_supported` is each required scope as `${resourceUrl}/${scope}` (the Application ID URI plus the short name, per Microsoft's guidance).
  - `bearerChallenge(s: ActiveMcpSignIn, error?: "invalid_token" | "insufficient_scope"): string`. It builds `Bearer resource_metadata="<metadataUrl>", scope="<scopes_supported joined by a space>"`, with `error="<error>", ` inserted after `Bearer ` when `error` is given.
  - `hasRequiredPermission(principal: Principal, s: McpSignIn): boolean`. Rules:
    - `true` when both lists are empty, or when `principal.oidc` is absent: a static token or scope assertion is not an OAuth token, so its own rules apply as today.
    - For `type: "user"`: some required scope is in `oidc.scopes`.
    - For `type: "app"`: some required role is in `oidc.appRoles`.
    - Comparison is case-sensitive (Microsoft: scope values are case-sensitive).

- [ ] **Step 1: Write the failing tests**

Tests:

- `the metadata names the resource, the authorization server, full scope URIs and header bearer only`. It asserts the exact object for `resourceUrl` `https://mcp.example.us/mcp` and scope `mcp.access`: `scopes_supported` is `["https://mcp.example.us/mcp/mcp.access"]`.
- `metadata paths are the root and the path-suffixed well-known URIs`.
- `the challenge carries resource_metadata and scope, and the error when given`. It checks the exact strings for no error, `invalid_token` and `insufficient_scope`.
- `a user token needs one of the required scopes`. A user with `["mcp.access"]` is permitted; one with `["other"]` or `["MCP.ACCESS"]` is not.
- `an app token without a required role is not permitted`. An app with `appRoles: []` is refused even if it carries scopes, and is refused when `requiredAppRoles` is empty. An app with `["Mcp.Access"]` and that role configured is permitted.
- `credentials without an OIDC identity are unaffected`. A static admin principal and a scoped principal with a `subject` are both permitted.
- `no requirement configured permits every principal`.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/mcp test -- signin`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement `signin.ts`**

- [ ] **Step 4: Run them to verify they pass**

Run: `pnpm --filter @rag/mcp test -- signin`
Expected: PASS, 7 tests

- [ ] **Step 5: Commit**

```bash
git add apps/mcp/src/transports/signin.ts apps/mcp/src/transports/signin.test.ts
git commit -m "feat(mcp): protected-resource metadata, bearer challenge and permission check"
```

### Task 5: Serve the metadata, and answer 401 and 403 with the challenge

**Files:**

- Create: `apps/mcp/src/transports/auth-guard.ts` (the guard moves out of `http.ts`)
- Modify: `apps/mcp/src/transports/http.ts`, `apps/mcp/src/main.ts`, `apps/mcp/src/index.ts` (export `createHttpApp`)
- Test: `apps/mcp/src/transports/http-auth.test.ts`

**Interfaces:**

- Consumes: Task 3 (`config.mcp.signIn`, `isSignInAdvertised`); Task 4 (every export).
- Produces:
  - `HttpTransportOptions.signIn?: McpSignIn`
  - `createHttpApp(opts: Omit<HttpTransportOptions, "port">): express.Express`. `startHttp` becomes `createHttpApp(opts)` plus `listen(port)`, with the same behavior.
  - `createAuthGuard(deps: { authProvider: AuthProvider; allowedOrigins: readonly string[]; signIn: McpSignIn | undefined; logger: Logger }): (req: Request, res: Response, next: NextFunction) => Promise<void>`. On success it sets `res.locals.principal: Principal`, which Task 6 reads.

Guard order:

1. The `Origin` check is unchanged: 403 with no challenge.
2. With no bearer credential: 401.
3. When `authenticate` returns `null`: 401.
4. When `hasRequiredPermission` is false: 403, body `{ "error": "Forbidden: insufficient scope" }`.
5. Otherwise call `next()`.

When `isSignInAdvertised(signIn)` holds, these responses carry `WWW-Authenticate`:

- step 2: `bearerChallenge(s)`;
- step 3: `bearerChallenge(s, "invalid_token")`;
- step 4: `bearerChallenge(s, "insufficient_scope")`.

Without advertisement the 401 is exactly today's (no header), and step 4 still applies whenever a required list is non-empty, without a header. The async-error path in `http.ts` (`guard(...).catch`) answers 401 with the step-3 header.

Metadata routes: when sign-in is advertised, both `metadataPaths` answer `GET` with `protectedResourceMetadata(s)` as JSON and `Cache-Control: max-age=3600`. They are registered outside `/mcp`, so no token and no Origin check applies. When sign-in isn't advertised the paths fall through to Express's 404.

`main.ts` passes `signIn: config.mcp.signIn` to `startHttp`. It logs once at startup, through pino, either `{ resource, authorizationServer }` with "MCP sign-in discovery advertised", or nothing.

- [ ] **Step 1: Write the failing tests**

`http-auth.test.ts` setup:

- `createHttpApp` is listening on port 0, called through global `fetch`.
- `buildServer` returns a bare `new McpServer({ name: "t", version: "0" })`.
- A stub `AuthProvider` maps credentials to principals:
  - `user-ok` → scoped, `oidc` user with `["mcp.access"]`;
  - `user-noscope` → `oidc` user with `["other"]`;
  - `app-ok` → `oidc` app with `["Mcp.Access"]`;
  - `app-norole` → `oidc` app with `[]`;
  - `static` → `{ kind: "admin" }`;
  - anything else → `null`.
- The initialize body is a JSON-RPC `initialize` with `protocolVersion` `"2025-06-18"`, sent with `Accept: application/json, text/event-stream`.

Tests:

- `serves protected-resource metadata at the root and path-suffixed well-known URLs without a token`. Both return 200 with the Task 4 object, and neither requires `Authorization`.
- `the metadata routes are absent when sign-in is not advertised`. Both return 404.
- `a request without a token gets 401 with the resource_metadata and scope challenge`. It asserts the exact `WWW-Authenticate` value.
- `an invalid token gets 401 with error="invalid_token"`
- `a user token without the required scope gets 403 insufficient_scope, and one with it initializes`. This pairs the refused `user-noscope` with the permitted `user-ok` (200 and an `mcp-session-id` header).
- `an app token without a required role gets 403; with the role it initializes`. This pairs `app-norole` with `app-ok`.
- `a static token still initializes when scopes are required`
- `without sign-in configuration, a 401 carries no WWW-Authenticate header`
- `a disallowed Origin is refused with 403 before authentication, without a challenge`

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/mcp test -- http-auth`
Expected: FAIL (`createHttpApp` not exported)

- [ ] **Step 3: Implement `auth-guard.ts` and the `http.ts` and `main.ts` changes**

- [ ] **Step 4: Run the MCP suite**

Run: `pnpm --filter @rag/mcp test && pnpm --filter @rag/mcp typecheck && wc -l apps/mcp/src/transports/http.ts`
Expected: PASS, including the unmodified `http-session.test.ts`, `server.test.ts` and `tool-schemas.test.ts`; `http.ts` under 800 lines

- [ ] **Step 5: Commit**

```bash
git add apps/mcp/src/transports/auth-guard.ts apps/mcp/src/transports/http.ts apps/mcp/src/transports/http-auth.test.ts apps/mcp/src/main.ts apps/mcp/src/index.ts
git commit -m "feat(mcp): serve protected-resource metadata and challenge 401 and 403"
```

### Task 6: Bind each session to the caller who opened it

Once callers are users, a session id that leaks (they are logged at `info`) must not let another valid caller act as the first one. The MCP security best practices say servers must not use sessions for authentication.

**Files:**

- Modify: `apps/mcp/src/transports/auth-guard.ts` (add `sessionOwnerKey`), `apps/mcp/src/transports/http.ts` (store the owner on the binding; compare it on every request that names a session)
- Test: `apps/mcp/src/transports/http-auth.test.ts`

**Interfaces:**

- Consumes: Task 5 (`res.locals.principal`).
- Produces: `sessionOwnerKey(principal: Principal): string`. It is built as follows:
  - when `principal.oidc` is present: `JSON.stringify(["oidc", oidc.tenantId, oidc.objectId, principal.consumerId ?? null])`;
  - otherwise: `JSON.stringify([principal.kind, principal.actor ?? null, principal.kind === "scoped" ? principal.subject ?? null : null, principal.consumerId ?? null])`.

  It never contains the credential, so a refreshed OIDC token for the same user and client keeps its session.

`bindings` gains `owner: string`, set at initialize from the guard's principal. For POST, GET and DELETE, a session whose owner differs from `sessionOwnerKey(res.locals.principal)` is answered exactly as an unknown session:

- POST gets `sendSessionNotFound`;
- GET and DELETE get `404 "Unknown session"`.

The session itself stays open. The mismatch is logged at `warn` with the session id only.

- [ ] **Step 1: Write the failing tests** (in `http-auth.test.ts`; the stub provider gains `user-b`, a second user, and `user-ok-refreshed`, the same identity as `user-ok`)

Tests:

- `a session refuses a request carrying another caller's token`. `user-ok` initializes, then `user-b` with that session id gets 404 on POST (a `tools/list`), GET and DELETE. Afterwards `user-ok` still lists tools on the same session.
- `an expired token mid-session gets the challenge, and a refreshed token for the same user continues the session`. An unknown credential on the session gets 401 with `error="invalid_token"`; `user-ok-refreshed` then gets 200 on the same session.
- `a static token's session refuses a different static token`. This uses two `{ kind: "admin", actor }` principals with different actors.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/mcp test -- http-auth`
Expected: FAIL (the second caller gets 200)

- [ ] **Step 3: Implement `sessionOwnerKey` and the binding check**

- [ ] **Step 4: Run the MCP suite**

Run: `pnpm --filter @rag/mcp test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/mcp/src/transports/auth-guard.ts apps/mcp/src/transports/http.ts apps/mcp/src/transports/http-auth.test.ts
git commit -m "feat(mcp): bind each session to the caller who opened it"
```

### Task 7: The code-tool identity rule

Spec §6: code tools act only for a caller with a verified directory identity. Static tokens, admin static tokens included, reach no repo-mirrored code, and they get an explicit "no user identity" error, never an empty result. Spec §2: a caller sees a repo only if the git host lets them read it, so an admin user is filtered by their own principals too. Spec §6 also admits headless agents' workload-identity app tokens, granted repos explicitly on the access list, so `type: "app"` is accepted. Its only principal is `user:<service-principal-oid>`.

**Files:**

- Create: `packages/services/src/user-scope.ts`, `apps/mcp/src/user-scope.ts`
- Modify: `packages/services/src/authz.ts` (export `principalsOf`), `packages/services/src/errors.ts` (`UserIdentityRequiredError`), `packages/services/src/index.ts` (export both), `packages/core/src/errors.ts` (`ECHOABLE_ERROR_CODES` gains `USER_IDENTITY_REQUIRED`, with its audit comment), `apps/api/src/error-handler.ts` (`STATUS_BY_CODE.USER_IDENTITY_REQUIRED = 403`), `apps/mcp/src/tool-error.ts` (`CLIENT_FAULT_CODES` gains it)
- Test: `packages/services/src/user-scope.test.ts`, `apps/mcp/src/user-scope.test.ts`, `packages/core/src/errors.test.ts` (extend the echoable-codes test), `apps/api/src/error-handler.test.ts` (403 mapping)

**Interfaces:**

- Consumes: Task 2 (`Principal.oidc`, `OidcIdentity`); `ScopeResolverDeps`, `GroupResolutionError`, `userPrincipal`, `groupPrincipal` and `tenantPrincipal`, as `authz.ts` uses them.
- Produces (**the interface Plan 7 builds on**):
  - `class UserIdentityRequiredError extends RagError`, in `packages/services/src/errors.ts`, with code `"USER_IDENTITY_REQUIRED"` and constructor `(reason: "no-user" | "directory-off" = "no-user")`. Its message is one of two fixed strings, so the code is echoable:
    - `no-user`: `"this tool needs a signed-in user: connect with Entra sign-in; static tokens, scope assertions and the local stdio channel carry no user identity"`
    - `directory-off`: `"this tool needs directory lookups, which are off on this server (ACL_ENFORCEMENT)"`
  - `interface UserScope { identity: OidcIdentity; scope: AuthorizationScope }`. The returned `scope.aclPrincipals` is never `null`.
  - `resolveUserScope(principal: Principal | null, scope: AuthorizationScope, deps: ScopeResolverDeps): Promise<UserScope>`, in `@rag/services`. Here `scope` is the caller's already resolved session or request scope.
  - `requireUserScope(deps: CoreDeps, scope: AuthorizationScope, caller: AuditCaller): Promise<UserScope>`, in `apps/mcp/src/user-scope.ts`. It is `resolveUserScope(caller.principal, scope, { ...deps.scopeResolver, groupResolver: deps.groupResolver })`. A Plan 7 code tool calls it first inside `guardToolHandler` and then passes `UserScope.scope` to its service. Plan 7's API routes call `resolveUserScope(request.principal ?? null, <the route's resolved scope>, <the route's scope deps>)`.

`resolveUserScope` steps, in order:

1. If `principal?.oidc` is absent, throw `new UserIdentityRequiredError()`.
2. If `scope.enforcedSourceIds` is `[]` (deny-all), return `{ identity, scope }` unchanged, with no directory read.
3. If `scope.aclPrincipals` already contains `userPrincipal(identity.objectId)` (a scoped OIDC user whose scope already holds directory principals), return `{ identity, scope }`.
4. If `deps.groupResolver` is undefined, throw `new UserIdentityRequiredError("directory-off")`.
5. Otherwise read `deps.groupResolver.resolve(identity.objectId)`. A `GroupResolutionError` propagates; any other error is wrapped in one, as `authz.ts` does. Return `{ identity, scope: { enforcedSourceIds: scope.enforcedSourceIds, aclPrincipals: [user, ...groups, tenant if tenantMember] } }`. That set is built exactly as `authz.ts`'s `principalsOf` builds it: export that helper from `authz.ts` and reuse it, don't copy it.

Step 5 is what an admin user (`ADMIN_SCOPE`, or a knowledge-base-narrowed admin scope) and an app identity reach. Freshness comes from the resolver's own `ACL_GROUP_CACHE_SECONDS` cache. MCP sessions holding directory principals already age out through `isSessionScopeStale`.

- [ ] **Step 1: Write the failing tests**

`packages/services/src/user-scope.test.ts` uses a fake `GroupResolver` that counts calls and returns `{ groupIds: [G1], tenantMember: true, tenantId: T1, resolvedAt: 1 }` for the user. For the app's object id it returns `{ groupIds: [], tenantMember: false, … }` (Graph's 404 answer).

```ts
it("static tokens, stdio and scope assertions are refused with USER_IDENTITY_REQUIRED", async () => {
  for (const p of [
    null,
    { kind: "admin" },
    { kind: "admin", actor: "token:abc" },
    { kind: "scoped", allowedSourceIds: ["s1"] },
    { kind: "scoped", allowedSourceIds: ["s1"], subject: OID },
  ]) {
    await expect(
      resolveUserScope(p as Principal | null, ADMIN_SCOPE, {
        groupResolver: fake,
      }),
    ).rejects.toMatchObject({ code: "USER_IDENTITY_REQUIRED" });
  }
  // paired: an OIDC user on the same deps is admitted
  await expect(
    resolveUserScope(oidcUser, ADMIN_SCOPE, { groupResolver: fake }),
  ).resolves.toBeDefined();
});
it("an admin user gets their own principals, not the admin bypass", async () => {
  const r = await resolveUserScope(
    { kind: "admin", oidc: userIdentity },
    ADMIN_SCOPE,
    { groupResolver: fake },
  );
  expect(r.scope).toEqual({
    enforcedSourceIds: null,
    aclPrincipals: [`user:${OID}`, `group:${G1}`, `tenant:${T1}`],
  });
});
```

Further tests:

- `a knowledge-base-narrowed admin keeps its sources and gains its principals`. Scope `{ enforcedSourceIds: ["kb1"], aclPrincipals: [] }` gives `["kb1"]` plus the user's principals.
- `a scoped user whose scope already holds their principals is returned unchanged without a directory read`. The fake's call count stays 0.
- `an app identity resolves to its own object id only`. The result is `aclPrincipals: [`user:${APP_OID}`]`.
- `a deny-all scope stays deny-all without a directory read`
- `with directory lookups off, an OIDC caller gets the directory-off error`. The test asserts the exact message.
- `a directory failure propagates as GroupResolutionError`

`apps/mcp/src/user-scope.test.ts`:

- `a code tool guarded by requireUserScope answers a static admin with the explicit error`. Wrap a handler in `guardToolHandler`. For `caller.principal = { kind: "admin" }` the result has `isError: true`, and its text contains the `no-user` message (proof the code is echoable, so the agent sees the reason and never an empty result). Pair it with an OIDC user, whose handler receives a `UserScope` and returns normally.

Extend:

- `packages/core/src/errors.test.ts`: `USER_IDENTITY_REQUIRED` is echoable.
- `apps/api/src/error-handler.test.ts`: `USER_IDENTITY_REQUIRED maps to 403 with its message`.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/services test -- user-scope && pnpm --filter @rag/mcp test -- user-scope`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement it.** Write the error class, export `principalsOf` from `authz.ts`, and add `user-scope.ts` in services and in MCP. Then add the code to the three allow and status lists, each with a one-line comment naming `UserIdentityRequiredError`.

- [ ] **Step 4: Run the affected packages**

Run: `pnpm -r build && pnpm --filter @rag/core --filter @rag/services --filter @rag/mcp --filter @rag/api test`
Expected: PASS, including `tool-error.test.ts` and `error-handler.test.ts`

- [ ] **Step 5: Commit**

```bash
git add packages/services/src/user-scope.ts packages/services/src/user-scope.test.ts packages/services/src/errors.ts packages/services/src/authz.ts packages/services/src/index.ts packages/core/src/errors.ts packages/core/src/errors.test.ts apps/api/src/error-handler.ts apps/api/src/error-handler.test.ts apps/mcp/src/tool-error.ts apps/mcp/src/user-scope.ts apps/mcp/src/user-scope.test.ts
git commit -m "feat(services): code-tool identity rule, resolveUserScope"
```

### Task 8: Infra settings

**Files:**

- Modify: `infra/azure/src/settings.ts` (`auth.mcpSignIn`), `infra/azure/src/app-specs/core.ts` (`serverEnv`, and `mcpEnv(s, o)`)
- Test: `infra/azure/src/settings.test.ts`, `infra/azure/src/app-specs/core.test.ts`

**Interfaces:**

- Consumes: Tasks 2–3 (the variable names); Task 1 (the authorization-server default).
- Produces:
  - The settings field `auth.mcpSignIn?: { scope: string; appRole?: string; authorizationServer?: string }`. `scope` must match `/^[^\s/]+$/`; `authorizationServer` must be a URL.
  - Its `superRefine` rule: `auth.mcpSignIn` requires `auth.oidcAudience` and `mcpExternal: true`. Each failure is reported with `fieldIssue` on `["auth", "mcpSignIn"]`.

Env when `auth.mcpSignIn` is set:

- On `rag-api` and `rag-mcp` (`serverEnv`): `OIDC_ALLOWED_TENANT_IDS=<auth.tenantId>`.
- On `rag-mcp` only (`mcpEnv`):
  - `MCP_RESOURCE_URL=https://rag-mcp.<containerAppsDefaultDomain>/mcp`;
  - `MCP_AUTHORIZATION_SERVER`: `<authorizationServer>`, else `${graphEndpoints(s.cloud.m365).authorityHost}/${s.auth.tenantId}/oauth21/2026-08`;
  - `MCP_REQUIRED_SCOPES=<scope>`;
  - `MCP_REQUIRED_APP_ROLES=<appRole>`, only when `appRole` is set.

Without `auth.mcpSignIn`, no app's env changes.

- [ ] **Step 1: Write the failing tests**

`core.test.ts`:

- `mcp sign-in sets the resource, authorization server and scopes on mcp, and tenant pinning on api and mcp`. It asserts the exact values with `exampleOutputs()`. For `cloud.m365` `gcchigh` the authorization server is on `login.microsoftonline.us`.
- `without mcpSignIn neither app gets sign-in variables`
- `an explicit authorizationServer overrides the derived one`

`settings.test.ts`:

- `mcpSignIn without oidcAudience is refused`
- `mcpSignIn with internal-only mcp is refused`
- `a full scope URI is refused as mcpSignIn.scope`

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/infra-azure test -- core settings`
Expected: FAIL

- [ ] **Step 3: Implement it**

- [ ] **Step 4: Run them to verify they pass, with the parity check**

Run: `pnpm --filter @rag/infra-azure test`
Expected: PASS, including the unmodified `compose-parity.test.ts`, which checks compose-to-Azure only, so the new Azure-only variables need no compose entry

- [ ] **Step 5: Commit**

```bash
git add infra/azure/src/settings.ts infra/azure/src/settings.test.ts infra/azure/src/app-specs/core.ts infra/azure/src/app-specs/core.test.ts
git commit -m "feat(infra): MCP sign-in discovery settings"
```

### Task 9: Decision record, docs and the client runbook

**Files:**

- Modify:
  - `docs/architecture/DECISIONS.md`: an index row and a new section;
  - `docs/architecture/ARCHITECTURE.md`: the MCP authentication paragraph;
  - `apps/mcp/AGENTS.md`: two bullets;
  - `docs/operations/AZURE-DEPLOYMENT.md`: the `auth.mcpSignIn` row and a new "MCP user sign-in" runbook section.

- [ ] **Step 1: Write the decision record.** Use the next free `D-<nn>` on `origin/main` at execution time (expected D-48 by the index's build order: Plan 2 D-46, Plan 3 D-47), so check before numbering. Title: "Agents sign in to MCP as their user; code tools need an Entra identity". Follow the existing record format (Date 2026-12-28, Decision, Why, Rejected, Consequences, Status `active`, Source: the spec path in `~/dev/graphrag`).
  - **Decision:** RFC 9728 metadata with the 401 and 403 challenge; tenant pinning on the API and MCP; `scp` and app-role checks on MCP; sessions bound to their opener; and `resolveUserScope` as the only gate for code tools, with admins filtered by their own principals.
  - **Rejected:** an OBO exchange (spec §6); static tokens on code tools (spec §6); `scp` checks on the API (they would refuse existing non-MCP OIDC callers for no gain); DCR and CIMD (Entra has no registration endpoint, and CIMD is preview and global-cloud only).
  - **Consequences:** app-only tokens need an app role and an explicit repo grant (Plan 3 admin entries); sign-in depends on the Entra OAuth 2.1 profile in the boundary (Task 1), or, where it's missing, on the static metadata proxy (Task 10), which changes no token rule.

- [ ] **Step 2: Write the runbook section** in `AZURE-DEPLOYMENT.md`.
  - App registration:
    - add `https://rag-mcp.<domain>/mcp` as an Application ID URI on the API registration;
    - expose the delegated scope (for example `mcp.access`);
    - define the application role that headless agents need (for example `Mcp.Access`, allowed member type "Applications"), and set `auth.mcpSignIn.appRole` to it;
    - set `requestedAccessTokenVersion: 2`, so `OIDC_AUDIENCE` is the client-ID GUID;
    - preauthorize each user-facing client application for the delegated scope.
  - Task 1's result, including Step 3's when it ran (whether `resource` was accepted, and any `iss` in the redirect). Also whether Task 10's proxy is on.
  - **Launch-client sign-in checks.** The owner runs these against the deployed MCP server in the target boundary; they are not automated tests. For each check record the client, its version, the date, who ran it, and pass or fail for every line. A failed line goes to the owner. Don't work around it.
    - **Common checks for the three user clients**, each run with a test user who holds the scope:
      1. Discovery: the client finds the protected-resource metadata from the 401 challenge. If Task 10 runs, it also finds the authorization-server metadata at `https://rag-mcp.<domain>/.well-known/oauth-authorization-server`.
      2. Sign-in opens the Azure Government login page and completes with PKCE S256.
      3. `tools/list` succeeds.
      4. A second test user, whose token lacks `mcp.access` (consent revoked or scope removed), gets 403 `insufficient_scope`.
      5. After the access token expires, the client refreshes and keeps working.
    - **Claude Code:**
      - register a public client with redirect `http://localhost:<port>/callback`;
      - run `claude mcp add --transport http --client-id <id> --callback-port <port> rag https://rag-mcp.<domain>/mcp`;
      - authenticate from `/mcp`;
      - run common checks 1–5.
    - **VS Code / GitHub Copilot:**
      - add the server to `mcp.json` as an `http` server with the MCP URL, then sign in when VS Code prompts.
      - Record whether VS Code signed in with its own Microsoft registration in this tenant, or needed the client ID registered here.
      - If it can do neither, the check fails.
      - Run common checks 1–5.
    - **Copilot CLI:**
      - add the server to the CLI's MCP configuration with the MCP URL, then sign in when prompted.
      - Record the registration it used, as for VS Code.
      - Run common checks 1–5.
    - **Custom headless agent** (app token, no discovery, so it doesn't depend on Task 1 or Task 10):
      1. Register the agent as an application with a certificate or federated credential (no client secret), and assign it the app role.
      2. Get a token by client credentials from `https://login.microsoftonline.us/<tenant-id>/oauth2/v2.0/token` with `scope=<AppIDURI>/.default`. Check that it carries `roles` with the app role and no `scp`.
      3. `initialize` and `tools/list` succeed.
      4. The same agent with its role assignment removed gets 403 `insufficient_scope`.
      5. The agent's object id is recorded for Plan 3's admin entries.
    - **Deferred until Plan 7 ships** (not in this plan's "Done when"): a static token on a code tool gets `USER_IDENTITY_REQUIRED`; each user client sees only repos its user can read; the headless agent sees only the repos granted to `user:<its object id>`.

- [ ] **Step 3: Update `apps/mcp/AGENTS.md`.** One bullet says sessions are bound to their opener (`sessionOwnerKey`). One says code tools must call `requireUserScope` first and pass its `scope`, never the session scope. Update `ARCHITECTURE.md` to match.

- [ ] **Step 4: Check the docs**

Run: `pnpm format:check`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add docs/architecture/DECISIONS.md docs/architecture/ARCHITECTURE.md apps/mcp/AGENTS.md docs/operations/AZURE-DEPLOYMENT.md
git commit -m "docs: MCP user sign-in decision record and runbook"
```

### Task 10 (conditional): Authorization-server metadata proxy for Azure Government

**Run only if** Task 1 recorded that the OAuth 2.1 profile isn't available on `login.microsoftonline.us` **and** Task 1 Step 3's gate passed. Otherwise skip this task, and record "skipped: profile available" in the progress log.

The MCP server becomes the "authorization server" that its protected-resource metadata names, but only as a static RFC 8414 document. That document advertises PKCE and points at Entra's v2.0 authorize and token endpoints in Azure Government.

Nothing else changes:

- Users still sign in at Entra, and Entra still issues the tokens.
- The token check (`OIDC_ISSUER` = `<authorityHost>/<tid>/v2.0`, `OIDC_AUDIENCE`, Entra's JWKS, tenant pinning, `scp` and role checks) is untouched.
- generic-rag serves no authorize, token, registration or OpenID route, so codes and tokens never pass through it.

**Files:**

- Modify: `packages/core/src/mcp-signin-config.ts` (the `authorizationServerProxy` field and its rules), `packages/core/src/config.ts` (pass `oidc.issuer` to `parseMcpSignIn`), `env.example`
- Create: `apps/mcp/src/transports/authorization-server-metadata.ts`
- Modify: `apps/mcp/src/transports/auth-guard.ts` or `http.ts`, whichever holds Task 5's metadata routes (register one more route)
- Modify: `infra/azure/src/settings.ts`, `infra/azure/src/app-specs/core.ts`
- Test: `packages/core/src/mcp-signin-config.test.ts`, `packages/core/src/oidc-auth.test.ts`, `apps/mcp/src/transports/authorization-server-metadata.test.ts` (new), `apps/mcp/src/transports/http-auth.test.ts`, `infra/azure/src/app-specs/core.test.ts`, `infra/azure/src/settings.test.ts`

**Interfaces:**

- Consumes: Task 3 (`McpSignIn`, `parseMcpSignIn`, `isSignInAdvertised`), Task 5 (`createHttpApp`, the metadata route registration), Task 8 (`auth.mcpSignIn`).
- Produces:
  - `McpSignIn.authorizationServerProxy: { authorizationEndpoint: string; tokenEndpoint: string } | null`. The schema defaults it to `null`, so Tasks 3–5 behave as before.
  - `parseMcpSignIn`'s second parameter widens to `{ issuer?: string; allowedTenantIds?: readonly string[] } | undefined`, which `OidcConfig` still satisfies.
  - `authorizationServerMetadata(s: ActiveMcpSignIn & { authorizationServerProxy: NonNullable<McpSignIn["authorizationServerProxy"]> })`. It returns exactly:

```ts
{
  issuer: s.authorizationServer,                    // RFC 8414 §2 REQUIRED; equals the origin of s.resourceUrl (§3.3)
  authorization_endpoint: proxy.authorizationEndpoint, // REQUIRED: https://login.microsoftonline.us/<tid>/oauth2/v2.0/authorize
  token_endpoint: proxy.tokenEndpoint,              // REQUIRED: https://login.microsoftonline.us/<tid>/oauth2/v2.0/token
  response_types_supported: ["code"],               // REQUIRED
  grant_types_supported: ["authorization_code", "refresh_token"],
  code_challenge_methods_supported: ["S256"],       // MCP: clients MUST refuse without it; Entra v2.0 accepts S256
  token_endpoint_auth_methods_supported: ["none"],  // public clients with PKCE
  scopes_supported: [...s.requiredScopes.map((x) => `${s.resourceUrl}/${x}`), "offline_access"],
}
```

The document leaves these out on purpose:

- `jwks_uri`: Entra signs the tokens, not this issuer.
- `registration_endpoint`: Entra has no DCR.
- `authorization_response_iss_parameter_supported`: per RFC 9207 the proxy can't promise that Entra's `iss` matches it.
- `userinfo_endpoint` and any OpenID field: the proxy is not an OpenID provider.

Env (startup fails with an `Error` naming the variable):

| Variable                           | Rule                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MCP_PROXY_AUTHORIZATION_ENDPOINT` | `https:`, no query or fragment. Set together with `MCP_PROXY_TOKEN_ENDPOINT` or not at all. Requires `MCP_RESOURCE_URL`.                                                                                                                                                                                                                 |
| `MCP_PROXY_TOKEN_ENDPOINT`         | The same rules.                                                                                                                                                                                                                                                                                                                          |
| (with both set)                    | `MCP_AUTHORIZATION_SERVER` must equal `new URL(MCP_RESOURCE_URL).origin`: the issuer has no path, so the document lives at `/.well-known/oauth-authorization-server` (RFC 8414 §3.1). Both endpoints' hosts must equal the host of `OIDC_ISSUER`, so the proxy can only send clients to the identity provider whose tokens are accepted. |

Route: when sign-in is advertised and `authorizationServerProxy` is set, `GET /.well-known/oauth-authorization-server` returns the document as JSON with `Cache-Control: max-age=3600`. It sits outside `/mcp`, with no token and no Origin check, like Task 5's metadata routes. Nothing is served at `/.well-known/openid-configuration`: the ID tokens Entra issues carry Entra's issuer, so presenting the proxy as an OpenID provider would be false. MCP clients try the RFC 8414 path first.

Infra:

- The settings field `auth.mcpSignIn.authorizationServerProxy?: boolean` can't be set together with `authorizationServer`, and the `superRefine` reports the conflict on `["auth", "mcpSignIn"]`.
- When it's true, `mcpEnv` sets:
  - `MCP_AUTHORIZATION_SERVER=https://rag-mcp.<containerAppsDefaultDomain>`;
  - `MCP_PROXY_AUTHORIZATION_ENDPOINT=${authorityHost}/${tenantId}/oauth2/v2.0/authorize`;
  - `MCP_PROXY_TOKEN_ENDPOINT=${authorityHost}/${tenantId}/oauth2/v2.0/token`.
- `OIDC_ISSUER` in `serverEnv` stays `${authorityHost}/${tenantId}/v2.0`.

- [ ] **Step 1: Write the failing tests**

`authorization-server-metadata.test.ts`:

- `the document carries the RFC 8414 required fields and PKCE S256`. It asserts the exact object above for `resourceUrl` `https://mcp.example.us/mcp`, scope `mcp.access` and the Azure Government endpoints.
- `the issuer equals the origin the document is served from`. It checks RFC 8414 §3.3 by building the metadata URL from `issuer` and comparing it to the route path.
- `no jwks_uri, registration_endpoint, iss-parameter or OpenID fields are advertised`

`http-auth.test.ts`:

- `serves authorization-server metadata without a token when the proxy is on`. It returns 200 with the exact document.
- `the authorization-server route is absent when the proxy is off`. It returns 404, as does sign-in advertised without the proxy.
- `no authorize, token, register or openid-configuration route exists`. `GET` and `POST` on `/authorize`, `/token`, `/register`, `/oauth2/v2.0/authorize`, `/oauth2/v2.0/token` and `/.well-known/openid-configuration` all return 404.
- `the proxy changes no token rule`. With the proxy on, the Task 5 pairs still hold: no token gets 401 with the challenge, `user-noscope` gets 403, `user-ok` initializes. The challenge's `resource_metadata` is unchanged.

`mcp-signin-config.test.ts`:

- `parses the proxy endpoints`
- `proxy endpoints on a different host than OIDC_ISSUER fail startup`
- `only one proxy endpoint set fails startup`
- `the proxy with an authorization server other than the resource origin fails startup`
- `a proxy endpoint over http fails startup`
- `the proxy without MCP_RESOURCE_URL fails startup`

`oidc-auth.test.ts`:

- `a token whose iss is the proxy issuer is refused`. It configures the provider exactly as production does (`issuer: "https://login.microsoftonline.us/<T1>/v2.0"`) and mints one token with `iss: "https://mcp.example.us"`, which is refused, and one with Entra's issuer, which is accepted. This pins down that the proxy's issuer is never an accepted token issuer.

Infra:

- `core.test.ts`: `authorizationServerProxy sets the resource origin as authorization server and the v2.0 endpoints on login.microsoftonline.us`. It also asserts that `OIDC_ISSUER` is unchanged.
- `settings.test.ts`: `authorizationServerProxy with authorizationServer is refused`.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/core test -- mcp-signin-config oidc-auth && pnpm --filter @rag/mcp test -- authorization-server-metadata http-auth && pnpm --filter @rag/infra-azure test -- core settings`
Expected: FAIL. The new tests fail. `a token whose iss is the proxy issuer is refused` may already pass, because it pins existing behavior; keep it as a guard.

- [ ] **Step 3: Implement it.** Write the config rules, `authorizationServerMetadata`, the route and the infra env. In `env.example`, document the two variables under "MCP Server", saying they are for Azure Government only when Task 1 found the profile absent. Add a line to Task 9's runbook section saying the proxy is on.

- [ ] **Step 4: Run the affected packages**

Run: `pnpm -r build && pnpm --filter @rag/core --filter @rag/mcp --filter @rag/infra-azure test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/mcp-signin-config.ts packages/core/src/mcp-signin-config.test.ts packages/core/src/config.ts packages/core/src/oidc-auth.test.ts env.example apps/mcp/src/transports/authorization-server-metadata.ts apps/mcp/src/transports/authorization-server-metadata.test.ts apps/mcp/src/transports/http.ts apps/mcp/src/transports/auth-guard.ts apps/mcp/src/transports/http-auth.test.ts infra/azure/src/settings.ts infra/azure/src/settings.test.ts infra/azure/src/app-specs/core.ts infra/azure/src/app-specs/core.test.ts docs/operations/AZURE-DEPLOYMENT.md
git commit -m "feat(mcp): authorization-server metadata proxy for Azure Government"
```

---

## Done when

- Task 1's result is recorded. Either the profile is available on `login.microsoftonline.us`, or Step 3's gate passed and Task 10 is done.
- In `~/dev/generic-rag-mcp-signin` on `feat/mcp-signin`, these pass with no database: `pnpm -r build`, `pnpm --filter @rag/core --filter @rag/services --filter @rag/mcp --filter @rag/api test`, `pnpm --filter @rag/infra-azure test`, `pnpm typecheck`, `pnpm lint` and `pnpm format:check`.
- With no new variable set, every pre-existing test passes unmodified.
- Review Focus tests 1–5 pass, and test 6 passes if Task 10 ran.
- `docker build -f apps/mcp/Dockerfile -t rag-mcp:signin-check .` succeeds.
- After deployment to the target boundary, all four launch clients pass every line of their sign-in check in Task 9's runbook, with results recorded: Claude Code, VS Code / GitHub Copilot, Copilot CLI and a custom headless agent. The lines marked "deferred until Plan 7" are excluded.
- Nothing registers a code tool yet. No branch is pushed and no PR is opened without the owner's go-ahead.
