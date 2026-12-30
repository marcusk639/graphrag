# Plan 11: Parser repo split into `rag-parser` — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** generic-rag's Python parser moves, with its history, into its own repo `marcusk639/rag-parser`, released as a versioned image. The image builds inside the deployment boundary with no package index, and generic-rag consumes a pinned release with no change in behavior.

**Architecture:** `rag-parser` is cut out of generic-rag with `git subtree split`, so its history comes along. Dependencies are frozen in a hash-checked `requirements.lock` and installed once into a **dependency base image** (`rag-parser-base`: Python, the apt packages and every wheel). rag-parser's own CI builds that base outside the boundary and publishes it to GHCR. The app `Dockerfile` is `FROM ${BASE_REGISTRY}/rag-parser-base@sha256:…` plus `COPY app/`, with no `RUN`, so it needs no network beyond a registry. generic-rag pins one release in `parser-release.json`: version, commit, image digest, base digest and the OpenAPI hash. Its deploy imports the base into the boundary's ACR by digest, or finds it already loaded. It then builds `rag-parser:<version>-<commit12>` from the pinned commit on the existing ACR Tasks agent pool (D-44), passing `BASE_REGISTRY=<acr>`. Compose, the e2e workflows and Railway use the published image, and the in-repo copy is deleted last.

**Not in this plan:**

- New parser features. The `/code-structure` contract (Plan 5) moves unchanged.
- Generating the engine's types from the OpenAPI document (Plan 7).
- Making the Node images (api, mcp, worker, web, teams-bot) build without internet egress. They still need npm, Docker Hub and GHCR through the NAT gateway (D-44).
- Runtime downloads by the parser. Unstructured's `hi_res` OCR layout model and NLTK data are fetched at first use; this plan doesn't bake them in.
- ACR transfer pipelines for fully disconnected boundaries. The decision record and the runbook name the preload path, but nothing automates it.
- Multi-architecture images, and branch protection on `rag-parser`.

**Tech Stack:** Python 3.12, FastAPI 0.166.0, pytest 9.2.0, pip-tools 7.7.0 (`pip-compile --generate-hashes`), pip-audit 2.10.1, Docker BuildKit (`linux/amd64` only), GHCR, Azure Container Registry with Tasks agent pools and `az acr import`, GitHub Actions; TypeScript 5.9, Vitest 4.1.12, Zod 4 and `yaml` in `@rag/infra-azure`.

**Spec:** `docs/superpowers/specs/2026-12-28-graphrag-design.md` (§3 "the parser becomes a standalone, versioned service", §4 image builds, §12 the parser split, §14 step 3, §16 history). Plan index: `docs/superpowers/plans/2026-12-28-graphrag-plan-index.md`. Depends on Plan 5 (`docs/superpowers/plans/2026-12-28-plan-05-code-structure.md`), whose Interfaces are the contract here.

## Global Constraints

- **Repos and worktrees.**
  - generic-rag work happens on branch `feat/parser-split` in a new worktree. Never touch `~/dev/generic-rag` itself; another session holds it. Create the worktree before Task 1, based on Plan 5 until it merges:
    ```bash
    git -C ~/dev/generic-rag fetch origin
    if git -C ~/dev/generic-rag merge-base --is-ancestor feat/code-structure origin/main; then BASE=origin/main; else BASE=feat/code-structure; fi
    git -C ~/dev/generic-rag worktree add ../generic-rag-parser-split -b feat/parser-split "$BASE"
    cd ~/dev/generic-rag-parser-split && pnpm install && pnpm -r build
    ```
    When Plan 5 merges later, move onto it with `git rebase --onto origin/main feat/code-structure feat/parser-split`.
  - `rag-parser` lives at `~/dev/rag-parser`. It stays a local repo until gate G1.
  - Paths in Parts A–B are relative to `~/dev/rag-parser`. Paths in Parts C–E are relative to `~/dev/generic-rag-parser-split`.
- **Owner go-ahead gates.** Nothing below happens without the owner's explicit go-ahead at execution time. Each is marked **[G1]**, **[G2]** or **[G3]** where it occurs.
  - **G1** (Tasks 8–9): create the GitHub repo under `marcusk639`, push to it, make the GHCR packages public, tag the release.
  - **G2** (Task 15): push the generic-rag branch and open the PR, merge it (which activates the CI and deploy workflow edits), apply the Railway config, dispatch Azure deploys.
  - **G3** (Task 16): push and merge the cleanup PR that deletes `services/parser-py`. G3 does not wait for Plans 7 and 8. Their parser tasks (Plan 7 Task 11, Plan 8 Task 9) follow the parser to `rag-parser` as a 1.x minor release.
  - Before G2, commits that edit `.github/`, `infra/`, `.railway/` or `docker/` sit only on the local branch.
- **The contract doesn't change.** `GET /health`, `POST /parse` and `POST /code-structure` (Plan 5's v1 contract, `schemaVersion: 1`) keep their paths, fields and types. The released `openapi.json` must equal Plan 5's `services/parser-py/openapi.json` in everything except `info.version`, which goes from `0.2.0` to `1.0.0`. `HttpParserClient` and `@rag/core`'s generated types and Zod guards stay as Plan 5 left them.
- **No behavior change for generic-rag.**
  - The released image runs exactly the source at the split commit.
  - Its installed packages equal those of an image built from `services/parser-py` the same day (Task 4).
  - Its responses equal the pre-split image's on the parity corpus (Task 9).
- **Images.**
  - `linux/amd64` only, matching the deploy (`--platform linux/amd64`) and warm-base.
  - Every `FROM` is pinned by `@sha256:`. Never `:latest`.
  - Version tags are immutable: a release never overwrites an existing tag.
- **Actions.** Use only the actions generic-rag already uses: `actions/checkout@v7`, `actions/setup-python@v7`, `actions/setup-node@v7`, `docker/setup-buildx-action@v4`, `docker/login-action@v4`, `docker/build-push-action@v7`. Releases use the preinstalled `gh` CLI. generic-rag workflows use no repository secret other than `GITHUB_TOKEN` (`infra/azure/src/workflow.test.ts` enforces it), which is one reason `rag-parser` is public (my call; generic-rag is public).
- **Rules carried from Plan 1.**
  - 800-line cap per source file. generic-rag enforces it with `scripts/check-file-sizes.mjs`; rag-parser gets `tests/test_file_sizes.py`.
  - TS tests are colocated (`foo.ts` → `foo.test.ts`). Python tests stay in `tests/`, the parser's convention.
  - Log through the existing loggers: `logging.getLogger("parser")` in Python, never `print`; pino in TS, never `console.*`.
  - Never create or edit lint or formatter configs. `.prettierignore` keeps its `services/parser-py` line after the cleanup; the hook protects it, so tell the owner.
  - Conventional commits, staging files by name. No attribution lines in commit messages.
- **Next decision number.** Use the next number free in `docs/architecture/DECISIONS.md`'s index at execution time (expected D-50 by the index's build order). It is written `D-NN` below.

## Review Focus

1. **The new image's dependencies drift from what generic-rag ships today.** The old Dockerfile resolves transitive packages at build time, so a fresh lock could pick newer ones and change parsing output. The lock must reproduce the pre-split image's packages, and the outputs must match. Tests: Task 4, `the base installs exactly the pre-split image's packages`; Task 9, `parity check against the pre-split image`.
2. **The boundary has no route to PyPI, the PyTorch index, Debian mirrors or GHCR.** The in-boundary build must need only the boundary's own registry, and a base that was loaded beforehand must not be re-imported. Tests: Task 5, `test_the_app_image_runs_nothing` and the `--network=none` build; Task 13, `the base image is imported only when it is missing`.
3. **A release changes the contract, or generic-rag pins a release that doesn't match its generated types.** Tests: Task 2, `test_contract_v1.py`; Task 10, `the vendored OpenAPI document is the release's`; Task 12, `the running parser serves the vendored OpenAPI document`.
4. **One version ends up with two different contents.** This can come from a re-run release, a mutable ACR tag, or a pin that names a tag instead of a digest. Environments would then run different code under one name. Tests: Task 6, `test_write_refuses_a_tag_only_digest`; the release workflow refuses an existing tag; Task 10, `rejects extra keys, a tag-only digest and upper-case hex`; Task 13, `the ACR tag carries the commit` and `an existing tag is never rebuilt`.
5. **The new image fails in one Azure environment during the migration.** The rollout must stop before any app changes, and the in-repo build must still exist to roll back to. Tests: Task 13, `a missing parser image stops the rollout before any stage`; the cleanup (Task 16) runs only after every environment passes Task 15.

---

## Part A: `rag-parser`, local (`~/dev/rag-parser`)

### Task 1: The repo, with history

**Files:**

- Create (by the split): the whole tree of `services/parser-py` at `$BASE`
- Create: `.gitignore`, `CLAUDE.md`, `tests/test_file_sizes.py`
- Modify: `AGENTS.md` (standalone repo), `README.md` ("Running")

**Interfaces:**

- Produces: a repo whose first commits are `services/parser-py`'s history, rewritten to the repo root.

History is kept (my call; spec §16 left it to the builder). `git subtree split` is used, not `git filter-repo`: it writes new commits on a new branch and never rewrites generic-rag's history. The history is small: the 2026-12-15 import plus Plan 5's commits. generic-rag is already public, so nothing new is exposed.

- [ ] **Step 1: Split and import**

```bash
cd ~/dev/generic-rag-parser-split
git subtree split --prefix=services/parser-py "$BASE" -b rag-parser-export
git init -b main ~/dev/rag-parser
git -C ~/dev/rag-parser fetch ~/dev/generic-rag-parser-split rag-parser-export
git -C ~/dev/rag-parser reset --hard FETCH_HEAD
git branch -D rag-parser-export
```

- [ ] **Step 2: Verify the tree is identical**

Run: `test "$(git -C ~/dev/rag-parser rev-parse HEAD^{tree})" = "$(git -C ~/dev/generic-rag-parser-split rev-parse "$BASE":services/parser-py)" && echo same`
Expected: `same`. Record `SPLIT_SHA=$(git -C ~/dev/rag-parser rev-parse HEAD)` (the split tip, before any rag-parser commit) in the handoff note. Task 2's changelog and Task 8's re-check use it.

- [ ] **Step 3: Write the failing test** `tests/test_file_sizes.py`

`test_no_source_file_exceeds_800_lines`: every `*.py` under `app/`, `scripts/` and `tests/` (as listed by `git ls-files`) has at most 800 lines. The message names each offender and its count.

- [ ] **Step 4: Run it**

Run: `python3.12 -m venv .venv && . .venv/bin/activate && pip install -r requirements-dev.txt && python -m pytest tests/ -v`
Expected: PASS, the whole suite including the new test. The test only guards from here on.

- [ ] **Step 5: Make the repo standalone**

- `.gitignore`: `.venv/`, `__pycache__/`, `*.pyc`, `.pytest_cache/`, `.scratch/`, `.claude/`, `.remember/`.
- `CLAUDE.md`: one line, `@AGENTS.md`.
- `AGENTS.md`:
  - Drop the link to `../../AGENTS.md`. Instead, state that this is the standalone parser service, consumed by generic-rag's `HttpParserClient` (`packages/rag/src/parser/parser-client.ts`) at the version pinned in generic-rag's `parser-release.json`.
  - Carry over the rules: 800-line cap (`tests/test_file_sizes.py`); `logging.getLogger("parser")`, never `print`; no lint or format configs.
  - Replace "regenerate with `pnpm gen:parser-types` (needs the parser running…)" with "re-export `openapi.json` (`python -m scripts.export_openapi`); consumers regenerate their types from the released copy".
  - Keep every other bullet, including Plan 5's.
- `README.md` "Running": replace the generic-rag compose line with `docker build --platform linux/amd64 -t rag-parser .` and `docker run --rm -p 127.0.0.1:8000:8000 rag-parser`. Note that the image is amd64-only, so it runs under emulation on Apple Silicon.

- [ ] **Step 6: Commit**

```bash
git add .gitignore CLAUDE.md AGENTS.md README.md tests/test_file_sizes.py
git commit -m "chore: standalone rag-parser repo split from generic-rag with history"
```

### Task 2: Freeze the v1 contract and version 1.0.0

**Files:**

- Modify: `app/main.py` (`FastAPI(..., version="1.0.0")`), `openapi.json` (re-export), `README.md` (a "Versioning" section), `AGENTS.md`
- Create: `CHANGELOG.md`
- Test: `tests/test_contract_v1.py`

**Interfaces:**

- Consumes: the committed `openapi.json` (Plan 5 Tasks 5–6).
- Produces: the versioning policy, which every later release follows:
  - **Major:** any breaking contract change, such as a removed or renamed path or field, a changed type, or a changed line-numbering rule. A breaking change to `/code-structure` also bumps its `schemaVersion`.
  - **Minor:** an additive optional field or endpoint, a new language, or any change to extraction output (an `EXTRACTOR_VERSION` bump).
  - **Patch:** dependency or base bumps and fixes with no output change on the parity corpus (Task 7).

Starting at 1.0.0 marks the contract as stable now that other repos depend on it (my call). Only `info.version` changes in `openapi.json`.

- [ ] **Step 1: Write the failing tests** in `tests/test_contract_v1.py` (load `openapi.json`; `S = doc["components"]["schemas"]`)

```python
def req(name): return set(S[name].get("required", []))
def props(name): return set(S[name]["properties"])

def test_paths_and_methods():
    assert {p: set(doc["paths"][p]) for p in ("/health", "/parse", "/code-structure")} == {
        "/health": {"get"}, "/parse": {"post"}, "/code-structure": {"post"}}

def test_parsed_document_shape():
    assert req("ParsedDocument") == {"title", "markdown"}
    assert {"title", "markdown", "tables", "metadata", "codeLayout"} <= props("ParsedDocument")
    assert req("ParsedTable") == {"markdown"}

def test_code_structure_v1_shape():
    assert S["CodeStructureResponse"]["properties"]["schemaVersion"]["const"] == 1
    assert req("CodeStructure") == {"language", "extractorVersion", "lineCount", "hasErrors", "truncated",
                                    "definitions", "references", "imports", "literals"}
    assert req("CodeDefinition") == {"kind", "name", "qualifiedName", "lineStart", "lineEnd"}
    assert req("CodeReference") == {"kind", "name", "qualifier", "line", "enclosing"}
    assert req("CodeImport") == {"module", "name", "alias", "line"}
    assert req("CodeLiteral") == {"value", "shape", "line"}
    assert req("CodeLayout") == {"language", "extractorVersion", "lineCount", "chunkBoundaries"}
    assert req("ChunkBoundary") == {"lineStart", "lineEnd"}

def test_code_languages_are_the_v1_set():
    assert set(S["CodeStructure"]["properties"]["language"]["enum"]) == {
        "typescript", "tsx", "javascript", "python", "java", "csharp", "go"}

def test_major_version_is_1():
    assert doc["info"]["version"].split(".")[0] == "1", "a breaking change needs a major bump and a new contract test"
```

The schema names are the ones Plan 5's snapshot uses (`@rag/core` reads `components["schemas"]["CodeStructure"]` and the others). Assert against what the snapshot actually contains:

- If Pydantic emits `-Output` variants, use those names.
- If the snapshot leaves a defaulted field out of `required`, move that field into a `props(...)` assertion.

Never change a model to make a contract test pass. The snapshot is the contract, and Step 4 checks that only `info.version` moved.

- [ ] **Step 2: Run them to verify they fail**

Run: `python -m pytest tests/test_contract_v1.py -v`
Expected: FAIL only on `test_major_version_is_1` (`0`). Any other failure means Plan 5's contract differs from its plan; stop and report it.

- [ ] **Step 3: Bump to 1.0.0 and re-export**

Set `version="1.0.0"` in `app/main.py`, then run `python -m scripts.export_openapi`.

- [ ] **Step 4: Verify only the version moved, then run everything**

Run: `diff <(jq -S 'del(.info.version)' openapi.json) <(git -C ~/dev/generic-rag-parser-split show "$BASE":services/parser-py/openapi.json | jq -S 'del(.info.version)') && python -m pytest tests/ -v`
Expected: no diff output, and all tests PASS

- [ ] **Step 5: Document**

- `CHANGELOG.md`: a `## 1.0.0` entry saying it is the first standalone release, moved from generic-rag `services/parser-py` at `SPLIT_SHA`, with the contract identical to the in-repo parser and only `info.version` changed.
- `README.md` "Versioning": the policy above, and that every release publishes `openapi.json` and `parser-release.json`.
- `AGENTS.md`: a bullet saying a breaking change edits `tests/test_contract_v1.py` (or adds `test_contract_v2.py`) and bumps the major version.

- [ ] **Step 6: Commit**

```bash
git add app/main.py openapi.json tests/test_contract_v1.py CHANGELOG.md README.md AGENTS.md
git commit -m "feat: freeze the v1 HTTP contract and release as 1.0.0"
```

### Task 3: Hash-locked dependencies matching today's image

**Files:**

- Create: `requirements.lock`, `scripts/lock.sh`
- Modify: `AGENTS.md` (dependency bullets)
- Test: `tests/test_lock.py`

**Interfaces:**

- Produces:
  - `requirements.lock`: pip-compile output, with `--hash` on every requirement and the PyTorch `--extra-index-url` kept.
  - `scripts/lock.sh [constraints-file]`. It runs `pip-compile --generate-hashes --allow-unsafe --strip-extras [-c <constraints>] -o requirements.lock requirements.txt` with `pip-tools==7.7.0`, inside `PYTHON_IMAGE`. `PYTHON_IMAGE` is a variable at the top of the script, set to `python:3.12-slim@sha256:<index digest>`. Use the digest `docker buildx imagetools inspect python:3.12-slim` reports when this task runs.

`requirements.txt` stays the hand-edited list of top-level pins, so Plan 5's `GRAMMAR_VERSIONS` guard and Dependabot keep working on it. The lock is regenerated from it. Only the base image (Task 4) installs from the lock.

- [ ] **Step 1: Write the failing tests** in `tests/test_lock.py`

- `test_every_top_level_pin_is_locked_at_the_same_version`: each `name==version` in `requirements.txt` appears in `requirements.lock` with the same version (names normalized per PEP 503).
- `test_every_locked_requirement_has_a_hash`: every requirement line has at least one `--hash=sha256:`.
- `test_torch_is_locked_to_the_cpu_build`: the lock has `torch==…+cpu` and `torchvision==…+cpu`, plus the `--extra-index-url https://download.pytorch.org/whl/cpu` line.
- `test_lock_script_and_base_share_the_python_digest`: the `@sha256:` in `scripts/lock.sh`'s `PYTHON_IMAGE` equals the one in `docker/base.Dockerfile`'s `FROM`. Mark it skipped until Task 4 creates that file, then remove the skip in Task 4.

- [ ] **Step 2: Run them to verify they fail**

Run: `python -m pytest tests/test_lock.py -v`
Expected: FAIL (`requirements.lock` missing)

- [ ] **Step 3: Capture today's image and lock against it**

```bash
mkdir -p .scratch
docker build --platform linux/amd64 -t rag-parser:pre-split ~/dev/generic-rag-parser-split/services/parser-py
docker run --rm --platform linux/amd64 rag-parser:pre-split pip freeze > .scratch/pre-split-freeze.txt
scripts/lock.sh .scratch/pre-split-freeze.txt
```

The constraints make every transitive version match the image generic-rag builds today. That image is also what Task 9 compares against. If pip-compile can't satisfy a constraint, record the package, both versions and the reason for the handoff note, and loosen only that line.

- [ ] **Step 4: Run them to verify they pass**

Run: `python -m pytest tests/test_lock.py -v`
Expected: 3 PASS, 1 SKIPPED

- [ ] **Step 5: Document in `AGENTS.md`**

- `requirements.txt` holds the top-level pins.
- After any change to it, run `scripts/lock.sh` and commit both files.
- A Dependabot pip PR fails `test_lock.py` until the lock is regenerated.
- A lock change needs a new base image (Task 4) and a re-pin (Task 9's procedure).

- [ ] **Step 6: Commit**

```bash
git add requirements.lock scripts/lock.sh tests/test_lock.py AGENTS.md
git commit -m "build: hash-locked dependencies matching the shipped parser image"
```

### Task 4: The dependency base image

**Files:**

- Create: `docker/base.Dockerfile`, `scripts/check_base_label.py`, `.github/workflows/base.yml`
- Modify: `tests/test_lock.py` (remove the skip)
- Test: `tests/test_base_dockerfile.py`, `tests/test_check_base_label.py`

**Interfaces:**

- Produces:
  - `docker/base.Dockerfile`:
    - `FROM python:3.12-slim@sha256:<same digest as lock.sh>`;
    - the old Dockerfile's `ENV` lines;
    - the same `apt-get install --no-install-recommends libreoffice poppler-utils tesseract-ocr libmagic1 pandoc curl` with the list cleanup;
    - `WORKDIR /app`, `COPY requirements.lock .`, `RUN pip install --require-hashes --no-deps -r requirements.lock && pip check`;
    - the old `useradd --create-home --uid 10001 appuser && chown -R appuser:appuser /app`;
    - `ARG LOCK_SHA256` and `LABEL org.opencontainers.image.source="https://github.com/marcusk639/rag-parser" rag-parser.lock-sha256="${LOCK_SHA256}"`.

    If an sdist-only package fails to build under `--require-hashes`, add `--no-build-isolation`. Its build tools are already in the lock (`--allow-unsafe`).

  - `scripts/check_base_label.py`:
    - `lock_sha256(path: Path) -> str`
    - `label_mismatch(labels: dict[str, str], lock_sha: str) -> str | None`, which returns the error text or `None`
    - CLI: `python -m scripts.check_base_label <image-ref>` reads the labels with `docker image inspect` and exits 1 on a mismatch, logging through `logging.getLogger("parser")`.
  - `.github/workflows/base.yml`:
    - runs on `push` to `main` when `docker/base.Dockerfile`, `requirements.lock` or the workflow changes, and on `workflow_dispatch`;
    - has `permissions: contents: read, packages: write`, and logs in to `ghcr.io` with `docker/login-action@v4` and `GITHUB_TOKEN`;
    - builds `linux/amd64` with `--build-arg LOCK_SHA256=$(sha256sum requirements.lock | cut -d' ' -f1)`;
    - pushes `ghcr.io/marcusk639/rag-parser-base:${{ github.sha }}` (no `latest`) and prints the pushed digest to the run summary, as generic-rag's `warm-base.yml` does.

- [ ] **Step 1: Write the failing tests**

- `tests/test_base_dockerfile.py`:
  - `test_one_from_pinned_by_digest`
  - `test_installs_only_the_hash_checked_lock` (`--require-hashes`, `--no-deps` and `requirements.lock` are present; `requirements.txt` is absent)
  - `test_apt_packages_match_the_pre_split_image` (exactly the six packages)
  - `test_labels_the_lock_hash`
- `tests/test_check_base_label.py`:
  - `test_matching_label_passes`
  - `test_missing_label_fails_naming_the_label`
  - `test_stale_label_fails_naming_both_hashes`
- Remove the skip from `test_lock_script_and_base_share_the_python_digest`.

- [ ] **Step 2: Run them to verify they fail**

Run: `python -m pytest tests/test_base_dockerfile.py tests/test_check_base_label.py tests/test_lock.py -v`
Expected: FAIL (files missing)

- [ ] **Step 3: Implement the base Dockerfile, the label check and `base.yml`**

- [ ] **Step 4: Run them to verify they pass**

Run: same as Step 2
Expected: PASS

- [ ] **Step 5: The base installs exactly the pre-split image's packages**

```bash
docker build --platform linux/amd64 -f docker/base.Dockerfile --build-arg LOCK_SHA256="$(sha256sum requirements.lock | cut -d' ' -f1)" -t rag-parser-base:dev .
diff <(docker run --rm rag-parser-base:dev pip freeze | sort) <(sort .scratch/pre-split-freeze.txt)
diff <(docker run --rm rag-parser-base:dev dpkg-query -W | sort) <(docker run --rm rag-parser:pre-split dpkg-query -W | sort)
python -m scripts.check_base_label rag-parser-base:dev
```

Expected: both diffs are empty, apart from any line Task 3 recorded as loosened, and the label check passes. A difference in the apt list means the two `python:3.12-slim` resolutions differ: rebuild `pre-split` and the base the same day.

- [ ] **Step 6: Commit**

```bash
git add docker/base.Dockerfile scripts/check_base_label.py .github/workflows/base.yml tests/test_base_dockerfile.py tests/test_check_base_label.py tests/test_lock.py
git commit -m "build: dependency base image installed from the hash-checked lock"
```

### Task 5: The app image builds with no network

**Files:**

- Modify: `Dockerfile` (rewrite)
- Create: `.dockerignore`, `scripts/_http.py`, `scripts/smoke.py`, `tests/transport.py`
- Test: `tests/test_dockerfile.py`, `tests/test_smoke.py`

**Interfaces:**

- Consumes: Task 4's base image.
- Produces:
  - `Dockerfile`, in this order:
    - a header comment: built inside the deployment boundary from a digest-pinned base, runs nothing, so it needs only a registry;
    - `ARG BASE_REGISTRY=ghcr.io/marcusk639`;
    - `FROM ${BASE_REGISTRY}/rag-parser-base@sha256:<digest>`;
    - `COPY --chown=appuser:appuser app/ ./app/`, `USER appuser`, `EXPOSE 8000`;
    - the old `CMD ["uvicorn", "app.main:app", "--host", "::", "--port", "8000", "--workers", "2"]`, with the old IPv6 comment.
  - `.dockerignore`: `*`, `!app/`, `!Dockerfile`, `**/__pycache__`. `az acr build` honors the context's `.dockerignore`, so only `app/` and the Dockerfile `--file` names are uploaded.
  - `scripts/_http.py`:
    - `class Transport(Protocol)` with `get(path: str) -> tuple[int, Any]`, `post_json(path: str, body: dict) -> tuple[int, Any]` and `post_file(path: str, filename: str, mime: str, content: bytes) -> tuple[int, Any]`;
    - `class UrllibTransport(Transport)` with `__init__(self, base_url: str, token: str | None = None)`. It uses stdlib `urllib` only, builds multipart by hand and sends `X-Parser-Token` when a token is set.
  - `scripts/smoke.py`:
    - `smoke_failures(t: Transport) -> list[str]`. It checks that `/health` answers `{"status": "ok"}`, that `/parse` of `x.csv` (`a,b\n1,2\n`) gives `tables[0].headers == ["a", "b"]`, and that `/code-structure` on `{"text": "def f():\n    g()\n", "language": "python"}` gives `schemaVersion == 1` and a definition `f`.
    - CLI: `python -m scripts.smoke <url> [--token T]` exits 1 and logs each failure.
  - `tests/transport.py`: `class TestClientTransport` wrapping FastAPI's `TestClient(app)`.

The digest in `Dockerfile` is the dev base pushed to a local registry (Step 3). Task 9 replaces it with the digest `base.yml` publishes, as generic-rag's warm-base pin does. Until then, CI's image job fails at `FROM`; that is expected.

- [ ] **Step 1: Write the failing tests**

- `tests/test_dockerfile.py`:
  - `test_one_from_the_base_by_digest` (regex `^FROM \$\{BASE_REGISTRY\}/rag-parser-base@sha256:[0-9a-f]{64}$`)
  - `test_base_registry_defaults_to_ghcr`
  - `test_the_app_image_runs_nothing` (no `RUN` and no `ADD` instruction)
  - `test_cmd_is_unchanged`
  - `test_runs_as_appuser`
- `tests/test_smoke.py`:
  - `test_the_app_passes_its_own_smoke_test` (`smoke_failures(TestClientTransport()) == []`)
  - `test_a_broken_health_is_reported` (monkeypatch the health route to return `{"status": "down"}`; the failure names `/health`)

- [ ] **Step 2: Run them to verify they fail**

Run: `python -m pytest tests/test_dockerfile.py tests/test_smoke.py -v`
Expected: FAIL

- [ ] **Step 3: Implement, using a local registry for the base digest**

```bash
docker run -d --rm -p 127.0.0.1:5000:5000 --name rp-registry registry:2
docker tag rag-parser-base:dev localhost:5000/rag-parser-base:dev && docker push localhost:5000/rag-parser-base:dev
docker buildx imagetools inspect localhost:5000/rag-parser-base:dev --format '{{json .Manifest.Digest}}'
```

Put that digest in `Dockerfile`, then write the scripts and `.dockerignore`.

- [ ] **Step 4: Run the tests, then build offline and smoke the container**

```bash
python -m pytest tests/ -v
docker build --platform linux/amd64 --network=none --build-arg BASE_REGISTRY=localhost:5000 -t rag-parser:offline .
docker run -d --rm -p 127.0.0.1:8001:8000 --name rp-offline rag-parser:offline
python -m scripts.smoke http://127.0.0.1:8001
docker stop rp-offline rp-registry
```

Expected: tests PASS; the build succeeds with no network; smoke logs no failures and exits 0

- [ ] **Step 5: Commit**

```bash
git add Dockerfile .dockerignore scripts/_http.py scripts/smoke.py tests/transport.py tests/test_dockerfile.py tests/test_smoke.py
git commit -m "build: app image from the digest-pinned base with no build-time network"
```

### Task 6: CI, release manifest and the release workflow

**Files:**

- Create: `scripts/release_manifest.py`, `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `.github/dependabot.yml`
- Modify: `AGENTS.md`, `README.md` ("Releasing")
- Test: `tests/test_release_manifest.py`

**Interfaces:**

- Consumes: `Dockerfile` (Task 5), `openapi.json`, `scripts/check_base_label.py`, `scripts/smoke.py`.
- Produces, in `scripts/release_manifest.py`:
  - `app_version(main_py: str) -> str`: the `version=` keyword of the `FastAPI(...)` call, found with `ast`
  - `base_ref(dockerfile: str) -> tuple[str, str]`: `("ghcr.io/marcusk639/rag-parser-base", "sha256:…")`, built from the `BASE_REGISTRY` default and the `FROM` digest
  - `build_manifest(*, version: str, commit: str, digest: str, dockerfile: str, openapi: bytes) -> dict[str, str]`. It returns exactly the keys `version`, `commit`, `image` (`"ghcr.io/marcusk639/rag-parser"`), `digest`, `baseImage`, `baseDigest` and `openapiSha256`. It raises `ValueError` unless `version` matches `^\d+\.\d+\.\d+$`, `commit` matches `^[0-9a-f]{40}$`, and both digests match `^sha256:[0-9a-f]{64}$`.
  - CLI subcommands:
    - `app-version` prints the version;
    - `base-ref` prints `image@digest`;
    - `write --version V --commit C --digest D --out PATH` writes `json.dumps(m, indent=2, sort_keys=True) + "\n"`.
  - Logging goes through `logging.getLogger("parser")`. The two printing subcommands write their one value to `sys.stdout.write`; that is output, not logging.

This file is generic-rag's `parser-release.json`, byte for byte. generic-rag's schema (Task 10) mirrors these rules.

Workflows (logic lives in the tested scripts; the YAML only wires them):

- `ci.yml`, on `push` to `main` and `pull_request`:
  - `test`: setup-python 3.12 with the pip cache on `requirements-dev.txt`, `pip install -r requirements-dev.txt`, `python -m pytest tests/ -v`.
  - `audit`: `pip-audit==2.10.1 -r requirements.txt`, report-only, with the warning annotation copied from generic-rag's `ci.yml`.
  - `image`:
    1. free runner disk (generic-rag's `rm -rf` line);
    2. `docker pull --platform linux/amd64 "$(python -m scripts.release_manifest base-ref)"`;
    3. `python -m scripts.check_base_label` on that ref;
    4. `docker build --platform linux/amd64 --network=none -t rag-parser:ci .`;
    5. run the container, wait up to 60 s for `/health`, then `python -m scripts.smoke`.
- `release.yml`, on `push` of tags `v*.*.*`, with `permissions: contents: write, packages: write`:
  1. Log in to `ghcr.io` with `docker/login-action@v4` and `GITHUB_TOKEN`, then fail unless `${GITHUB_REF_NAME#v}` equals `app-version`.
  2. Fail with "version already released" if `docker manifest inspect ghcr.io/marcusk639/rag-parser:$VERSION` succeeds.
  3. Pull the base, check its label, build `--network=none` and smoke, as in `ci.yml`.
  4. `docker push ghcr.io/marcusk639/rag-parser:$VERSION`, then read the digest from `docker inspect --format '{{index .RepoDigests 0}}'`.
  5. `write` the manifest with `--commit "$GITHUB_SHA"`.
  6. `gh release create "$GITHUB_REF_NAME" openapi.json parser-release.json --title "$GITHUB_REF_NAME" --notes "See CHANGELOG.md. Image: ghcr.io/marcusk639/rag-parser@$DIGEST"`.

  It never pushes `latest`.

- `dependabot.yml`: weekly on Monday for `pip` (`/`), `github-actions` (`/`) and `docker` (`/docker`).
  - The `docker` entry ignores Python majors and minors, as generic-rag does.
  - Use `ignore: dependency-name "*rag-parser-base*"`; the base is re-pinned on purpose.
  - The commit prefixes are generic-rag's: `chore(deps)` and `ci(deps)`.

- [ ] **Step 1: Write the failing tests** in `tests/test_release_manifest.py`

- `test_app_version_reads_the_fastapi_call` (`"1.0.0"` from the real `app/main.py`)
- `test_base_ref_combines_the_registry_default_and_the_digest`
- `test_manifest_has_exactly_the_seven_keys` (the `openapiSha256` value equals the `sha256` of the given bytes)
- `test_write_refuses_a_tag_only_digest` (`digest="latest"` raises `ValueError`)
- `test_write_refuses_a_short_commit`
- `test_written_file_is_sorted_and_newline_terminated`

- [ ] **Step 2: Run them to verify they fail**

Run: `python -m pytest tests/test_release_manifest.py -v`
Expected: FAIL (module missing)

- [ ] **Step 3: Implement the script and the three workflow files**

- [ ] **Step 4: Run the whole suite and lint the workflows**

Run: `python -m pytest tests/ -v && python -c "import yaml,sys; [yaml.safe_load(open(f)) for f in sys.argv[1:]]" .github/workflows/*.yml .github/dependabot.yml`
Expected: PASS, and the YAML loads. If PyYAML isn't installed in the venv, run the second command with `pip install pyyaml` in a throwaway venv. Don't add PyYAML to the requirements.

- [ ] **Step 5: Document**

- `README.md` "Releasing":
  1. bump `version` in `app/main.py` per the policy;
  2. re-export `openapi.json` and update `CHANGELOG.md`;
  3. merge;
  4. tag `vX.Y.Z` on `main`.
- `AGENTS.md`: a bullet listing what a release publishes and why the base is pinned by digest.

- [ ] **Step 6: Commit**

```bash
git add scripts/release_manifest.py tests/test_release_manifest.py .github/workflows/ci.yml .github/workflows/release.yml .github/dependabot.yml README.md AGENTS.md
git commit -m "ci: test, audit, offline image build and immutable releases with a manifest"
```

### Task 7: The parity check

**Files:**

- Create: `scripts/parity_check.py`
- Modify: `AGENTS.md` (when to run it)
- Test: `tests/test_parity_check.py`

**Interfaces:**

- Consumes: `Transport`, `UrllibTransport` (Task 5); `TestClientTransport`.
- Produces:
  - `@dataclass(frozen=True) class Sample`: `name: str`, `endpoint: Literal["/parse", "/code-structure"]`, `filename: str | None`, `mime: str | None`, `content: bytes | None`, `body: dict | None`
  - `build_corpus() -> list[Sample]`. Generated in code, with no binary files committed. It covers:
    - CSV, TSV, Markdown, HTML, plain text and JSON;
    - an `.xlsx` with a formula, through openpyxl (a runtime dependency);
    - one code file per Plan 5 language through `/parse`;
    - the same seven through `/code-structure` with `filename`;
    - one CRLF code file.
  - `parity_differences(old: Transport, new: Transport) -> list[str]`: for each sample, compares status codes and the decoded JSON. The result names each differing sample and the first differing JSON path.
  - CLI: `python -m scripts.parity_check <old_url> <new_url> [--token T]` logs each difference and exits 1 when there are any.

The check runs once in this plan, against the pre-split image (Task 9). It is also the patch-level test in the versioning policy: a release whose parity against the previous release differs isn't a patch.

- [ ] **Step 1: Write the failing tests**

- `test_corpus_names_are_unique_and_cover_every_language`
- `test_an_app_matches_itself` (`parity_differences(TestClientTransport(), TestClientTransport()) == []`)
- `test_a_changed_response_is_named` (a transport wrapper that alters `markdown` for the CSV sample; the result has one entry naming that sample and `$.markdown`)
- `test_a_changed_status_is_named`

- [ ] **Step 2: Run them to verify they fail**

Run: `python -m pytest tests/test_parity_check.py -v`
Expected: FAIL

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run them to verify they pass**

Run: `python -m pytest tests/ -v`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add scripts/parity_check.py tests/test_parity_check.py AGENTS.md
git commit -m "test: response parity check between two parser images"
```

---

## Part B: publish `rag-parser` [G1]

Precondition: Plan 5 is merged into generic-rag `origin/main`.

### Task 8: Create the repo and publish the base **[G1: owner go-ahead required]**

**Files:** none changed, unless the re-split in Step 1 is needed.

- [ ] **Step 1: Re-check the split against `origin/main`**

Compare the tree of `SPLIT_SHA` (recorded in Task 1 Step 2) with `origin/main:services/parser-py`:

```bash
git -C ~/dev/generic-rag fetch origin
test "$(git -C ~/dev/rag-parser rev-parse "$SPLIT_SHA^{tree}")" = "$(git -C ~/dev/generic-rag-parser-split rev-parse origin/main:services/parser-py)" && echo same
```

Expected: `same`. If not, Plan 5 changed during its review. Redo Task 1 Step 1 from `origin/main`, then run `git rebase --onto <new split tip> "$SPLIT_SHA" main`. Record the new tip as `SPLIT_SHA`, and re-run the whole suite.

- [ ] **Step 2: Create and push** (owner go-ahead)

```bash
gh repo create marcusk639/rag-parser --public --description "Document and code parser service for generic-rag"
git -C ~/dev/rag-parser remote add origin git@github.com:marcusk639/rag-parser.git
git -C ~/dev/rag-parser push -u origin main
```

Expected: `ci.yml` runs. `test` and `audit` pass; `image` fails at `FROM` (the local digest; Task 9 fixes it). `base.yml` runs and prints a digest.

- [ ] **Step 3: Make the base package public** (owner, in the GHCR package settings; there is no API for it)

Run: `docker logout ghcr.io; docker pull --platform linux/amd64 ghcr.io/marcusk639/rag-parser-base@<printed digest> && python -m scripts.check_base_label ghcr.io/marcusk639/rag-parser-base@<printed digest>`
Expected: the anonymous pull succeeds and the label matches

### Task 9: Pin the base and release 1.0.0 **[G1: owner go-ahead required]**

**Files:**

- Modify: `Dockerfile` (the digest)

- [ ] **Step 1: Pin the published digest and verify**

Run: `python -m pytest tests/test_dockerfile.py -v && docker build --platform linux/amd64 --network=none -t rag-parser:pinned .`
Expected: PASS, and the build succeeds from GHCR

- [ ] **Step 2: Commit and push** (owner go-ahead)

```bash
git add Dockerfile
git commit -m "build: pin the published rag-parser-base digest"
git push
```

Expected: all three `ci.yml` jobs pass

- [ ] **Step 3: Tag the release** (owner go-ahead)

Run: `git tag -a v1.0.0 -m "rag-parser 1.0.0" && git push origin v1.0.0`
Expected: `release.yml` publishes `ghcr.io/marcusk639/rag-parser:1.0.0` and a GitHub release with `openapi.json` and `parser-release.json`. The owner makes the `rag-parser` package public, and `docker logout ghcr.io; docker pull ghcr.io/marcusk639/rag-parser:1.0.0` succeeds.

- [ ] **Step 4: Parity check against the pre-split image**

```bash
docker run -d --rm -p 127.0.0.1:8001:8000 --name rp-old rag-parser:pre-split
docker run -d --rm -p 127.0.0.1:8002:8000 --name rp-new ghcr.io/marcusk639/rag-parser:1.0.0
python -m scripts.parity_check http://127.0.0.1:8001 http://127.0.0.1:8002
docker stop rp-old rp-new
```

Expected: exit 0, no differences. This is the release gate for Part C. A difference is a bug in Tasks 3–5; fix it there and release 1.0.1. Never re-tag 1.0.0.

---

## Part C: generic-rag consumes the release (`~/dev/generic-rag-parser-split`, local)

### Task 10: The pinned release and the vendored contract

**Files:**

- Create:
  - `parser-release.json`: the 1.0.0 release asset, verbatim
  - `packages/core/parser-openapi.json`: the 1.0.0 release's `openapi.json`, verbatim
  - `infra/azure/src/parser-release.ts`, `infra/azure/src/parser-release-cli.ts`
- Modify:
  - `package.json`: `gen:parser-types` becomes `openapi-typescript packages/core/parser-openapi.json -o packages/core/src/parser-types.generated.ts`
  - `infra/azure/package.json`: script `"parser:release": "tsx src/parser-release-cli.ts"`
  - `packages/core/AGENTS.md`, `docs/agents/operations.md`: types come from the vendored release document, and how to move to a new release
- Test: `infra/azure/src/parser-release.test.ts`

**Interfaces:**

- Produces, in `infra/azure/src/parser-release.ts`:
  - `PARSER_RELEASE_PATH = join(import.meta.dirname, "../../../parser-release.json")`
  - `ParserReleaseSchema`, a strict `z.object` with:
    - `version`: `/^\d+\.\d+\.\d+$/`
    - `commit`: `/^[0-9a-f]{40}$/`
    - `image`: `z.literal("ghcr.io/marcusk639/rag-parser")`
    - `digest`: `/^sha256:[0-9a-f]{64}$/`
    - `baseImage`: `z.literal("ghcr.io/marcusk639/rag-parser-base")`
    - `baseDigest`: the same pattern as `digest`
    - `openapiSha256`: `/^[0-9a-f]{64}$/`
  - `type ParserRelease = z.infer<typeof ParserReleaseSchema>`
  - `readParserRelease(path?: string): ParserRelease`. It is memoized per path and throws with the path in its message.
  - `parserAcrTag(r: ParserRelease): string`, giving `` `${r.version}-${r.commit.slice(0, 12)}` ``. The commit is in the tag, so a mistaken re-release can't overwrite a version already in ACR.
  - `parserPublishedRef(r: ParserRelease): string`, giving `` `${r.image}:${r.version}@${r.digest}` ``
  - `releaseOutputs(r: ParserRelease): Record<string, string>` with the keys `version`, `commit`, `tag` (`parserAcrTag`), `image`, `digest`, `baseImage` and `baseDigest`
- In `parser-release-cli.ts`: `--github-output <path>` appends `key=value` lines from `releaseOutputs(readParserRelease())`. It writes to the file, not stdout, because `pnpm run` prints a banner there.

To move to a new release: copy both assets from the GitHub release, run `pnpm gen:parser-types`, and run this task's tests. Document this in `docs/agents/operations.md`.

- [ ] **Step 1: Write the failing tests** in `parser-release.test.ts`

- `the committed release file is valid`
- `rejects extra keys, a tag-only digest and upper-case hex`
- `the ACR tag carries the commit` (`parserAcrTag({ version: "1.0.0", commit: "abcdef123456" + "0".repeat(28), … })` is `"1.0.0-abcdef123456"`)
- `the published ref is pinned by digest`
- `the vendored OpenAPI document is the release's` (the sha256 of `packages/core/parser-openapi.json` equals `openapiSha256`)
- `releaseOutputs names every value the deploy job reads`
- `the CLI appends GitHub outputs to the given file` (temp file)

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/infra-azure test -- parser-release`
Expected: FAIL (module not found)

- [ ] **Step 3: Copy the assets, implement, and regenerate types**

Run `gh release download v1.0.0 -R marcusk639/rag-parser -p parser-release.json -p openapi.json -D .scratch-parser`. Move the files into place and delete the directory. Then run `pnpm gen:parser-types`.

- [ ] **Step 4: Verify the contract is unchanged**

Run: `git diff --exit-code packages/core/src/parser-types.generated.ts && diff <(jq -S 'del(.info.version)' packages/core/parser-openapi.json) <(jq -S 'del(.info.version)' services/parser-py/openapi.json) && pnpm --filter @rag/infra-azure test -- parser-release && pnpm --filter @rag/core test && pnpm typecheck`
Expected: no diffs, and everything PASSes. A diff in the generated types means the release isn't the contract Plan 5 built; stop.

- [ ] **Step 5: Commit**

```bash
git add parser-release.json packages/core/parser-openapi.json package.json infra/azure/package.json infra/azure/src/parser-release.ts infra/azure/src/parser-release-cli.ts infra/azure/src/parser-release.test.ts packages/core/AGENTS.md docs/agents/operations.md
git commit -m "feat(infra): pin rag-parser 1.0.0 and vendor its OpenAPI document"
```

### Task 11: Compose and the e2e workflows use the release (takes effect at G2)

**Files:**

- Modify:
  - `docker/docker-compose.yml`: the `parser` service drops `build` and gains `image: <parserPublishedRef>` and `platform: linux/amd64`
  - `docker/compose.prod.yml`: `image: ${PARSER_IMAGE:-<parserPublishedRef>}`
  - `.github/workflows/e2e.yml`, `.github/workflows/web-e2e.yml`: each "Build parser image" step becomes "Pull the pinned parser image"
  - `tests/e2e/README.md`, `AGENTS.md` (the bootstrap line comment), `SETUP.md` (the parser image comes from `rag-parser`)
- Test: `infra/azure/src/parser-consumers.test.ts`

**Interfaces:**

- Consumes: Task 10 (`readParserRelease`, `parserPublishedRef`).

The workflow step:

```yaml
- name: Pull the pinned parser image
  run: |
    ref="$(jq -r '.image + ":" + .version + "@" + .digest' parser-release.json)"
    docker pull --platform linux/amd64 "$ref"
    docker tag "$ref" rag-parser:e2e
```

(`rag-parser:web-e2e` in `web-e2e.yml`.) The "Run parser container" steps stay as they are.

- [ ] **Step 1: Write the failing tests** in `parser-consumers.test.ts` (parse with `yaml`, as `workflow.test.ts` does)

- `local compose runs the pinned image, not a build` (no `build` key; `image` equals `parserPublishedRef`; `platform` is `linux/amd64`)
- `production compose defaults to the pinned image`
- `the e2e workflows pull the pinned release and build no parser` (neither file contains `services/parser-py`; each has a step that reads `parser-release.json`, and the `jq` expression matches the published-ref format)

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/infra-azure test -- parser-consumers`
Expected: FAIL

- [ ] **Step 3: Edit the compose files, the workflows and the docs**

- [ ] **Step 4: Run them, then the e2e suite against the pulled image**

Run: `pnpm --filter @rag/infra-azure test -- parser-consumers && pnpm docker:down && pnpm docker:up && pnpm e2e`
Expected: PASS. Compose pulls `ghcr.io/marcusk639/rag-parser:1.0.0@sha256:…`, and the e2e suite passes against it.

- [ ] **Step 5: Commit**

```bash
git add docker/docker-compose.yml docker/compose.prod.yml .github/workflows/e2e.yml .github/workflows/web-e2e.yml infra/azure/src/parser-consumers.test.ts tests/e2e/README.md AGENTS.md SETUP.md
git commit -m "build: compose and e2e run the pinned rag-parser release"
```

### Task 12: The contract test on generic-rag's side

**Files:**

- Create: `tests/e2e/src/specs/parser-contract.spec.ts`

**Interfaces:**

- Consumes: `env` from `tests/e2e/src/env.ts` (`parserUrl`, `parserSecret`); `HttpParserClient` from `@rag/rag` (`parse({ content, mimeType, filename })` and Plan 5's `codeStructure(...)`); `CodeLayoutSchema` from `@rag/core`; `packages/core/parser-openapi.json`.

- [ ] **Step 1: Write the tests**

- `the running parser serves the vendored OpenAPI document`: `GET ${env.parserUrl}/openapi.json` deep-equals the vendored file. This ties the image under test to the types generic-rag compiles against.
- `parse returns tables for a CSV`: headers `["a", "b"]`.
- `parse returns a code layout the chunker accepts for a Python file`: `CodeLayoutSchema.parse(doc.codeLayout)` succeeds, and `lineCount` equals `markdown.split("\n").length`.
- `codeStructure answers schema version 1`: `codeStructure({ text: "def f():\n    g()\n", filename: "a.py" })` has a definition `f` and a call to `g` with `enclosing: "f"`.
- `an unsupported filename gives null`: `codeStructure({ text: "puts 1", filename: "a.rb" })` is `null`.

- [ ] **Step 2: Run them**

Run: `pnpm docker:up && pnpm e2e`
Expected: PASS, including the 5 `parser-contract` tests against the pinned image

- [ ] **Step 3: Commit**

```bash
git add tests/e2e/src/specs/parser-contract.spec.ts
git commit -m "test(e2e): contract test against the pinned rag-parser image"
```

### Task 13: Azure builds the parser inside the boundary (takes effect at G2)

**Files:**

- Modify:
  - `infra/azure/src/app-specs/core.ts`: `buildParser(o, parserTag)`, and `buildCoreSpecs(s, o, tag, parserTag)`
  - `infra/azure/src/app-specs/index.ts`: `buildAppSpecs(settings, outputs, imageTag, parserTag = parserAcrTag(readParserRelease()))`
  - `.github/workflows/azure-deploy.yml`: remove the `rag-parser` matrix row, add the `parser` job, and change `apps.needs` to `[infra, build, parser]`
  - `infra/azure/src/workflow.test.ts`: remove `rag-parser` from `IMAGES`
  - `docs/operations/AZURE-DEPLOYMENT.md`: in "In-VNet CI runner (D-43)", a "The parser image" paragraph; in section 9, a rollback note
- Test: `infra/azure/src/parser-workflow.test.ts`, `infra/azure/src/app-specs/core.test.ts` (add cases), `infra/azure/src/deploy-apps.test.ts` (add a case)

**Interfaces:**

- Consumes: Task 10 (`readParserRelease`, `parserAcrTag`, the `parser:release` script).
- Produces: the deploy runs `rag-parser:<version>-<commit12>` from the deployment's ACR. `deployApps`'s `checkImages` already refuses to roll out when that image is missing.

The parser tag is a repo constant, not a deploy input, so it defaults from the committed file. That leaves the existing call sites unchanged (my call).

**The `parser` job** (`needs: [infra, build]`). It runs serially after `build`, because `close acr` closes every lease the identity holds. It uses the same `runs-on`, `environment`, `ARM_*` env and `ACR_BUILD_POOL: ragbuild` as `build`, and a `timeout-minutes` of 90. Every value reaches `run:` through `env:`, never by `${{ }}` inside a script.

1. `actions/checkout@v7`, then `./.github/actions/azure-cli-setup` (same inputs as `build`).
2. **Read the release** (`id: release`): `pnpm --filter @rag/infra-azure run parser:release --github-output "$GITHUB_OUTPUT"`.
3. **In the VNet only**, all gated on `vars.RAG_RUNNER == 'vnet'`:
   - **Check the tag** (`id: present`): `az acr repository show -n "$ACR_NAME" --image "rag-parser:$PARSER_TAG"` sets `present=true` on success and `false` on failure. The runner reaches the registry's private endpoint.
   - **Ensure the base**, only if not present: when `az acr repository show -n "$ACR_NAME" --image "rag-parser-base@$BASE_DIGEST"` fails, run `az acr import -n "$ACR_NAME" --source "$BASE_IMAGE@$BASE_DIGEST" --repository rag-parser-base`. Import into a network-restricted registry works through the trusted-services bypass, which `registry.tf` already sets (`network_rule_bypass_option = "AzureServices"`). In a boundary that can't reach GHCR, the operator loads the base beforehand, and this step finds it.
   - **Check out the source**, only if not present: `actions/checkout@v7` with `repository: marcusk639/rag-parser`, `ref: ${{ steps.release.outputs.commit }}`, `path: .rag-parser`, `persist-credentials: false`. It is public, so no token is needed.
   - **Build on the agent pool**, only if not present:

     ```bash
     az acr build --registry "$ACR_NAME" --agent-pool "$ACR_BUILD_POOL" --image "rag-parser:$PARSER_TAG" \
       --file .rag-parser/Dockerfile --build-arg "BASE_REGISTRY=$ACR_LOGIN_SERVER" \
       --platform linux/amd64 --timeout 4800 .rag-parser
     ```

4. **Off the VNet**, gated on `vars.RAG_RUNNER != 'vnet'`: `az acr import -n "$ACR_NAME" --source "$PARSER_IMAGE@$PARSER_DIGEST" --image "rag-parser:$PARSER_TAG" --force`. Import is a control-plane call, so it needs no lease. `--force` is safe because the digest fixes the content.

- [ ] **Step 1: Write the failing tests**

`parser-workflow.test.ts`:

- `the build matrix no longer builds the parser`
- `the parser job runs after build and before apps`
- `it reads every value from the release file`
- `an existing tag is never rebuilt` (the base, checkout and build steps are gated on `steps.present.outputs.present != 'true'`)
- `the base image is imported only when it is missing` (`az acr import` follows a failed `az acr repository show` for `rag-parser-base@$BASE_DIGEST` in the same script, and imports with `--repository`, never a tag)
- `in the VNet it builds the pinned commit on the agent pool with the boundary's registry as base` (checks the checkout's `repository`, `ref` and `persist-credentials: false`, plus `--agent-pool`, `--build-arg "BASE_REGISTRY=$ACR_LOGIN_SERVER"`, `--file .rag-parser/Dockerfile`, `--platform linux/amd64`, and a `--timeout` below the job's)
- `off the VNet it imports the published image by digest and opens no lease` (no `azure:access` step in the job)
- `passes every workflow value through env`

`core.test.ts`:

- `the parser runs the pinned release, not the commit tag` (image is `<acr>/rag-parser:<parserAcrTag(readParserRelease())>`; the other apps keep `TAG`)
- `an explicit parser tag wins`

`deploy-apps.test.ts`:

- `a missing parser image stops the rollout before any stage`: the harness's `az acr repository show` fails only for `rag-parser:<tag>`, so `deployApps` rejects naming that image, and no stage is applied.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/infra-azure test -- parser-workflow core deploy-apps`
Expected: FAIL

- [ ] **Step 3: Implement the spec change, the workflow job and the runbook text**

The runbook paragraph covers:

- what the job does in each mode;
- that a version is built once per registry;
- the disconnected-boundary preload: copy `rag-parser-base@<baseDigest>` into the boundary's ACR by digest, for example with `oras copy` or an ACR transfer pipeline, before the first deploy;
- the rollback: revert the generic-rag commit that pinned the release. Until Task 16, that rebuilds the in-repo parser.

- [ ] **Step 4: Run the package suite**

Run: `pnpm --filter @rag/infra-azure test && pnpm typecheck && node scripts/check-file-sizes.mjs`
Expected: PASS, with `workflow.test.ts` and `compose-parity.test.ts` unchanged apart from `IMAGES`

- [ ] **Step 5: Commit**

```bash
git add infra/azure/src/app-specs/core.ts infra/azure/src/app-specs/index.ts infra/azure/src/app-specs/core.test.ts infra/azure/src/deploy-apps.test.ts infra/azure/src/parser-workflow.test.ts infra/azure/src/workflow.test.ts .github/workflows/azure-deploy.yml docs/operations/AZURE-DEPLOYMENT.md
git commit -m "feat(infra): build the pinned rag-parser on the in-VNet agent pool from a digest-pinned base"
```

### Task 14: Railway, the decision record and the architecture docs

**Files:**

- Modify:
  - `.railway/railway.ts`: the `parser` service source becomes `github("marcusk639/rag-parser", { branch: "main", checkSuites: false })`, with no `rootDirectory`. Railway follows `main` there, as it follows generic-rag's `main` today.
  - `docs/architecture/DECISIONS.md`: a `D-NN` index row and section; D-09's Source line gains "moved to `marcusk639/rag-parser` by D-NN"
  - `docs/architecture/ARCHITECTURE.md`:
    - the package table row `services/parser-py` becomes `rag-parser` (an external repo pinned in `parser-release.json`);
    - the "Parser sidecar" section opens with where the code lives and how a release is pinned.
  - `docs/COMPONENTS-CHEAT-SHEET.md`, `docs/agents/architecture.md`: the parser row and the Python rule point at `rag-parser`

- [ ] **Step 1: Write `D-NN`, "The parser is a separate repo, `rag-parser`, built inside the boundary from a digest-pinned dependency base"**

Use the existing record format: Date, Decision, Why, Rejected, Consequences, Status `active`, Source.

- **Decision:** `rag-parser` is versioned under the policy from Task 2. generic-rag pins one release in `parser-release.json`. Dependencies are frozen in `requirements.lock` and installed into `rag-parser-base`, which rag-parser CI builds outside the boundary. The app image has no `RUN`, and the deploy builds it on the D-44 agent pool from the pinned commit with `BASE_REGISTRY` set to the deployment's ACR. History was kept with `git subtree split`.
- **Why:** spec §12 (the parser serves both systems) and §4 (an in-boundary build from its own repo). Today's parser build fetches from PyPI, the PyTorch index and Debian mirrors through the NAT gateway, so it can't build in a boundary without egress.
- **Rejected:**
  - building from PyPI through the NAT gateway (the status quo; fails without egress);
  - a wheelhouse installed in the boundary (sdists rebuilt into wheels don't match the lock's hashes, and integrity still comes from a digest);
  - an internal package feed (a new service to accredit in every boundary);
  - importing the GHCR-built app image into the boundary (no build from reviewed source inside it).
- **Consequences:**
  - The base must reach each boundary's ACR by digest: by import where GHCR is reachable, by preload otherwise.
  - The Node images still need egress.
  - The parser still fetches OCR layout models and NLTK data at runtime.
  - `.prettierignore` keeps a stale line.
  - **Unverified until a sandbox deploy:** `az acr import` from GHCR into the private registry, in Azure Government; and the `ci` identity's right to import (Contributor includes `importImage/action`).

- [ ] **Step 2: Check the docs and Railway's plan**

Run: `node scripts/check-docs.mjs && pnpm format:check && pnpm lint`
Expected: PASS. Railway's `railway config plan` is run at G2, not here.

- [ ] **Step 3: Commit**

```bash
git add .railway/railway.ts docs/architecture/DECISIONS.md docs/architecture/ARCHITECTURE.md docs/COMPONENTS-CHEAT-SHEET.md docs/agents/architecture.md
git commit -m "docs: D-NN rag-parser repo split and in-boundary parser build"
```

---

## Part D: roll out [G2]

### Task 15: Merge, switch Railway and deploy each environment **[G2: owner go-ahead required for every step]**

- [ ] **Step 1: Run the full local gate**

Run: `pnpm test:fresh && pnpm e2e && pnpm typecheck && pnpm lint && pnpm format:check && node scripts/check-file-sizes.mjs && node scripts/check-docs.mjs`
Expected: all pass. The `TEST_DATABASE_URL` live suites run rather than skip.

- [ ] **Step 2: Push and open the PR** (owner go-ahead)

Run: `git push -u origin feat/parser-split`, then open a PR with a summary of Tasks 10–14 and a test plan.
Expected: CI's `quality`, `infra-azure`, `audit`, `parser` (still testing the in-repo copy), `E2E` and web E2E all pass

- [ ] **Step 3: Merge** (owner)

- [ ] **Step 4: Switch Railway** (owner go-ahead)

Run `railway config plan`, check that only the parser source changes, then `railway config apply`. Expected: the Railway parser builds from `rag-parser` and answers `/health`.

- [ ] **Step 5: Deploy each Azure environment** (owner go-ahead, one environment at a time, non-production first)

Dispatch **Azure deploy** for the environment.

Expected:

- The `parser` job logs either an agent-pool build of `rag-parser:1.0.0-<commit12>` (VNet) or an import (hosted).
- `apps` passes `checkImages`.
- `az containerapp show -n rag-parser -g <rg> --query "properties.template.containers[0].image"` gives `<acr>/rag-parser:1.0.0-<commit12>`, and the latest revision is healthy.
- After one source sync, the worker logs show no rise in `ParserError`.

Record each environment in the handoff note. If any environment fails, roll back by reverting the merge on `main` and re-dispatching: the in-repo parser still exists until Task 16.

## Part E: remove the in-repo parser [G3]

### Task 16: Delete `services/parser-py` **[G3: owner go-ahead required]**

Precondition: every Azure environment and Railway passed Task 15. This task does not wait for Plans 7 and 8: their parser tasks follow the parser to `rag-parser`.

**Files:**

- Delete: `services/parser-py/`
- Modify:
  - `.github/workflows/ci.yml`: remove the `parser` job and the `audit` job's "Audit parser dependencies (report-only)" step; that audit now runs in rag-parser
  - `.github/dependabot.yml`: remove the pip entry and the `/services/parser-py` docker directory
  - `scripts/check-file-sizes.mjs`: remove the `services/parser-py` `INCLUDE` pattern
  - `README.md` (tree)
  - `docs/architecture/ARCHITECTURE.md` (the `services/parser-py/app/` lines in "Parser sidecar")
  - comments citing `services/parser-py/...` in `packages/core/src/content-safety.ts`, `packages/rag/src/chunking/table-chunker.ts`, `packages/rag/src/parser/parser-client.ts` and `scripts/warm-model-verified.test.ts`: they now cite `marcusk639/rag-parser` with the same file path

- [ ] **Step 1: Branch from the merged main**

Run: `git fetch origin && git switch -c chore/remove-in-repo-parser origin/main`

- [ ] **Step 2: Delete and edit**

- [ ] **Step 3: Verify nothing still points at the old path**

Run: `git grep -n "services/parser-py" -- . ':!docs/superpowers/plans' ':!archive'`
Expected: only `.prettierignore` (a format config, hook-protected; tell the owner). Then run Task 15 Step 1's gate: everything passes.

- [ ] **Step 4: Commit, push and merge** (owner go-ahead)

```bash
git rm -r services/parser-py
git add .github/workflows/ci.yml .github/dependabot.yml scripts/check-file-sizes.mjs README.md docs/architecture/ARCHITECTURE.md packages/core/src/content-safety.ts packages/rag/src/chunking/table-chunker.ts packages/rag/src/parser/parser-client.ts scripts/warm-model-verified.test.ts
git commit -m "chore: remove the in-repo parser now that rag-parser is deployed everywhere"
git push -u origin chore/remove-in-repo-parser
```

Open the PR; the owner merges it.

---

## Done when

- `~/dev/rag-parser`:
  - `python -m pytest tests/ -v` passes.
  - The local app image builds with `--network=none` from the pinned base.
  - At G1, `marcusk639/rag-parser` has green CI and a public `ghcr.io/marcusk639/rag-parser:1.0.0` and `rag-parser-base`.
  - The parity check against the pre-split image shows no differences.
- `~/dev/generic-rag-parser-split` on `feat/parser-split`:
  - Task 15 Step 1's gate passes, including the e2e contract test against the pinned image.
  - The generated parser types are byte-identical to Plan 5's.
- Owner go-ahead given for each step taken at G1, G2 and G3. Each Azure environment and Railway runs the release, and the in-repo copy is deleted only after that.
- The handoff note records:
  - `SPLIT_SHA`;
  - any lock line loosened in Task 3;
  - the published base and release digests;
  - the parity result;
  - each environment's deploy outcome.
- No new parser behavior. The only changes generic-rag sees are where the image comes from and its tag.
