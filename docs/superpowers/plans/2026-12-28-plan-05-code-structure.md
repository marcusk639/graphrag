# Plan 5: `/code-structure` and code-aware chunking — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** generic-rag's in-repo parser gains a versioned `POST /code-structure` endpoint that extracts definitions, references, imports and literals (with their call context) from already-redacted code with tree-sitter, and code files are chunked at definition boundaries.

**Architecture:** `services/parser-py` gets an `app/code/` package: pinned py-tree-sitter grammars for TS/TSX/JS, Python, Java, C# and Go, one tags-style query file per language, and one extractor shared by both endpoints. `/code-structure` takes redacted text and returns the full `codeStructure` block. `/parse` gets a verbatim route for code files that returns the text unchanged plus a `codeLayout` of line ranges only, since `/parse` runs on raw bytes before redaction (spec §4). On the TS side, `@rag/core` gets the contract types and Zod guards, `HttpParserClient` gets `codeStructure()`, and `CompositeChunker` sends code with a usable layout to a new line-based `chunkCode`. Code documents fold a chunking tag into their content hash, so they re-chunk and prose documents don't.

**Not in this plan:** graph writes, the `rag.graph_extract` job that calls `/code-structure`, reference resolution, and generating engine types from the OpenAPI snapshot (Plan 7). The git connector (Plan 6). Service-call matching over `literals` (Plan 8). The repo split and image publishing (Plan 11). Storing line ranges on `chunks` rows, so vector-search citations for code show lines. JSX component references. Namespace and package prefixes in qualified names.

**Tech Stack:** Python 3.12, FastAPI 0.166.0, Pydantic 2.14.4, pytest 9.2.0, py-tree-sitter 0.27.0 plus six grammar packages (pins below); TypeScript 5.9, Vitest, Zod, `gpt-tokenizer` (o200k), `openapi-typescript`.

**Spec:** `docs/superpowers/specs/2026-12-28-graphrag-design.md` (§4 redaction after parsing and the line-number invariant, §8 Code row and languages, §12 the parser additions, §14 step 1). Plan index: `docs/superpowers/plans/2026-12-28-graphrag-plan-index.md`.

## Global Constraints

- **Baseline and worktree.** generic-rag `origin/main` (tip `93953f0` when this plan was written). Never touch `~/dev/generic-rag` itself; another session holds it. Create the worktree with `git -C ~/dev/generic-rag fetch origin && git -C ~/dev/generic-rag worktree add ../generic-rag-code-structure -b feat/code-structure origin/main`. Every path below is relative to `~/dev/generic-rag-code-structure`. On the fresh worktree, run `pnpm install && pnpm -r build`.
- **One repo.** No change to `~/dev/graphrag`; the engine and its version are untouched.
- **Python stays in `services/parser-py`.** Log with `logging.getLogger("parser")`, never `print`. Tree-sitter work runs through `run_in_threadpool`, as MarkItDown does (`services/parser-py/AGENTS.md`).
- **Redaction boundary (spec §4).** `/parse` sees raw bytes, so the only tree-sitter output it returns is `codeLayout`: a language, two integers and line ranges. No names and no strings. Names, references, imports and literals come only from `/code-structure`, which is called on redacted text.
- **Line numbers.** They are 1-based and inclusive. A line is an element of `text.split("\n")`: only U+000A ends a line, and CR, FF, VT and U+2028 don't. So `lineCount = text.count("\n") + 1`, which equals JS `markdown.split("\n").length`. Python code never uses `str.splitlines()`. Tree-sitter rows count U+000A only, so `line = row + 1`.
- **Pinned grammars (my call; spec §16).** Add exact pins to `services/parser-py/requirements.txt`: `tree-sitter==0.27.0`, `tree-sitter-javascript==0.25.0`, `tree-sitter-typescript==0.23.2`, `tree-sitter-python==0.25.0`, `tree-sitter-java==0.23.5`, `tree-sitter-c-sharp==0.25.1`, `tree-sitter-go==0.25.0`. Each ships prebuilt manylinux x86_64 and aarch64 wheels for CPython 3.12 (core `cp312`, grammars `abi3`), so the `python:3.12-slim` image needs no compiler and no Dockerfile change. All are MIT.
- **The build mechanism stays as it is.** The parser has no vendored wheels today. Its image runs `pip install -r requirements.txt` against PyPI (and the PyTorch index) at build time, and under D-44 the in-VNet ACR Tasks pool reaches them through the NAT gateway. Match that: exact pins, no wheel directory and no new index. Dependabot's weekly pip group will propose bumps. The `GRAMMAR_VERSIONS` guard (Task 1) fails those PRs until someone reviews the output change and bumps `EXTRACTOR_VERSION`.
- **Wire format is camelCase** (`_CamelModel` in `app/models.py`, `response_model_by_alias=True`). After Task 7, `pnpm gen:parser-types` reads the committed snapshot `services/parser-py/openapi.json` and no longer needs a running parser.
- **800-line hard cap per file.** `packages/ingestion/src/pipeline.ts` is at 785 lines, so Task 10 moves the hash into a new file and adds no net lines there.
- **Tests.** TS tests are colocated (`foo.ts` → `foo.test.ts`). Python tests follow the parser's existing convention in `services/parser-py/tests/`. Parser setup: `cd services/parser-py && python3.12 -m venv .venv && . .venv/bin/activate && pip install -r requirements-dev.txt` (`.venv/` is gitignored).
- **Logging and config.** TS logs through pino, never `console.*`. Don't create or edit lint or formatter configs; `services/parser-py` is already Prettier-ignored.
- **Retrieval-affecting change.** Chunking and the parser are covered by `docs/agents/quality-and-testing.md`, so `pnpm eval` runs before shipping (Done when).
- **Commits.** Conventional format (`feat(parser):`, `feat(core):`, `fix(core):`, `feat(rag):`, `feat(ingestion):`, `docs:`), staging files by name. No attribution lines in commit messages.

## The `/code-structure` contract (v1)

Plan 7 consumes this and Plan 11 moves it, so it is stated here once; the tasks implement it.

**Request.** `POST /code-structure`, `Content-Type: application/json`, `X-Parser-Token` when `PARSER_SECRET` is set.

| Field      | Type                                                                              | Notes                                                                                                 |
| ---------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `text`     | string                                                                            | Required. The stored, redacted text. At most `PARSER_MAX_CODE_BYTES` UTF-8 bytes (default 2,097,152). |
| `language` | `"typescript" \| "tsx" \| "javascript" \| "python" \| "java" \| "csharp" \| "go"` | Optional. Wins over `filename`.                                                                       |
| `filename` | string                                                                            | Optional. Only its lower-cased suffix is used. At least one of `language` and `filename` is required. |

Suffixes: `.ts .mts .cts` (and so `.d.ts`) → `typescript`; `.tsx` → `tsx`; `.js .jsx .mjs .cjs` → `javascript`; `.py .pyi` → `python`; `.java` → `java`; `.cs` → `csharp`; `.go` → `go`.

**Responses.**

- `200 { "schemaVersion": 1, "codeStructure": CodeStructure | null }`: `null` when the filename maps to no supported language.
- `401`: bad or missing token.
- `413`: `text` over the byte cap.
- `422`: neither `language` nor `filename`, an unknown `language` value, or text that isn't valid Unicode (a lone surrogate).

**`CodeStructure`** (every field is always present):

| Field              | Type               | Meaning                                                                                                                                                                     |
| ------------------ | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `language`         | `CodeLanguage`     | The grammar used                                                                                                                                                            |
| `extractorVersion` | integer ≥ 1        | `EXTRACTOR_VERSION` (1 from Task 1, 2 from Task 11). Bumped whenever a query, a grammar pin or an extraction rule changes output. Plan 7 folds it into its builder version. |
| `lineCount`        | integer ≥ 1        | `text.count("\n") + 1`                                                                                                                                                      |
| `hasErrors`        | boolean            | Tree-sitter found syntax errors. Results are still returned.                                                                                                                |
| `truncated`        | boolean            | A list hit its cap; the first N in source order are kept                                                                                                                    |
| `definitions`      | `CodeDefinition[]` | At most 5,000. Sorted by `lineStart`, then `lineEnd` descending.                                                                                                            |
| `references`       | `CodeReference[]`  | At most 30,000, in source order                                                                                                                                             |
| `imports`          | `CodeImport[]`     | At most 2,000, in source order                                                                                                                                              |
| `literals`         | `CodeLiteral[]`    | At most 5,000, in source order                                                                                                                                              |

The caps total 42,000, below the engine's `MAX_EVIDENCE_PER_DOCUMENT` (50,000), leaving room for file and import evidence (my call).

- `CodeDefinition { kind: "class" | "interface" | "struct" | "enum" | "type" | "function" | "method"; name: string; qualifiedName: string; lineStart: integer; lineEnd: integer }`
  - `qualifiedName` joins the enclosing definitions' names with `.` within the file (`Repo.get`, `load.inner`). A Go method's container is its receiver type (`Server.Start`). Namespaces and packages are not included, because the file path is already in the symbol key (my call).
  - Overloads may share a `qualifiedName`.
  - A function whose innermost enclosing definition is a class, interface, struct or enum has kind `method`.
  - `lineEnd` is `end_point.row + 1`. The exception: when `end_point.column == 0` and the end row is after the start row, it is `end_point.row`.
- `CodeReference { kind: "call" | "type"; name: string; qualifier: string | null; line: integer; enclosing: string | null }`
  - `call`: a function, method or constructor call (`new X()` is a call named `X`).
  - `type`: a type used in an annotation, `extends`, `implements` or a generic argument.
  - Plain value identifiers are not references (tags-style, spec §8). The parser can't tell in-repo from external, so it returns every reference; Plan 7 resolves them.
  - `qualifier` is the receiver or namespace text (`this.cache`, `fmt`, `h`). It is set only when that text is a dotted chain of identifiers (`this`, `self` and `super` count as identifiers), at most 256 characters; otherwise it is `null`.
  - `enclosing` is the `qualifiedName` of the innermost definition whose byte range contains the reference, or `null` at top level. A class's own `extends` and `implements` types fall inside its range, so their `enclosing` is that class.
  - `line` is the line of the name.
- `CodeImport { module: string; name: string | null; alias: string | null; line: integer }`: one row per imported name.
  - `name: null` means the whole module (`import x`, `import * as ns`, Go imports, C# `using`, CommonJS `require("x")`).
  - A default import has `name: "default"`. A wildcard has `name: "*"`.
  - Java and C#: `import a.b.C` gives `module: "a.b", name: "C"`; `using X = A.B.C;` gives `module: "A.B.C", name: null, alias: "X"`.
  - `module` has its quotes stripped.
- `CodeLiteral { value: string; shape: "url" | "route" | "name"; line: integer; callee: string | null; argIndex: integer | null; key: string | null }`: string literals for the service-call builder (spec §12).
  - `value` is the raw source text between the delimiters, with escapes untouched.
  - Skipped: literals with an interpolation, import sources, and values over 2,048 characters.
  - Shapes are tried in order (my call):
    - `url`: `^[A-Za-z][A-Za-z0-9+.-]*://\S+$`
    - `route`: `^/[A-Za-z0-9._~:@!$&'()*+,;=%{}/-]+$`
    - `name`: `^[A-Za-z][A-Za-z0-9_.:-]{2,127}$`
  - Anything else is dropped.
  - **Call context** (Task 11; Plan 8's U1, which needs it to match queue names only in a queue context). The three fields are null when they don't apply. A literal nested deeper (in an array, a concatenation, or a nested call's argument) gets none of them.
    - `callee`: set only when the literal is a direct positional argument of a call or constructor. It is the callee's source text with all whitespace removed, for example `client.send`, `ServiceBusClient.get_queue_sender` or `amqp.Channel.QueueDeclare`. For a constructor (`new QueueClient(…)` in TS, JS, Java and C#; a bare class call in Python) it is the type as written. Over 256 characters, it is null.
    - `argIndex`: the literal's 0-based position among that call's arguments, not counting comments. Set exactly when `callee` is. A keyword or named argument has neither; it sets `key`.
    - `key`: the name the literal is bound to, with whitespace removed. One of: an object or dict property key; a keyword or named argument (Python `queue_name=`, C# `queueName:`, a Java annotation's `queues =`, a C# attribute's `Name =`); a Go struct field or map key (`Topic:`); the left side of a variable, constant, field or property declaration with one name and one value; or the left side of a simple assignment (an identifier or a member chain such as `self.queue`). A quoted key gives its text between the delimiters. Over 128 characters, it is null.

**`CodeLayout`** (returned by `/parse` as `codeLayout`, only for code files): `{ language: CodeLanguage; extractorVersion: integer; lineCount: integer; chunkBoundaries: { lineStart: integer; lineEnd: integer }[] }`.

- Boundaries are the top-level definitions, plus the direct members of top-level classes, interfaces, structs and enums. Ranges are sorted by `lineStart` and either nest or are disjoint.
- An identical repeat of a range is dropped, and so is a range that partially overlaps an earlier one.

**Versioning.** `schemaVersion` changes only on a breaking change (a removed or renamed field, a changed type, or a change to line numbering). Additive optional fields keep it at 1. Clients reject a version they don't know. The OpenAPI document is committed as `services/parser-py/openapi.json`, and the app's version goes to `0.2.0`.

- **The call-context fields are additive: `schemaVersion` stays 1 and `extractorVersion` goes from 1 to 2** (Task 11). The parser always sends the three fields. The client schema treats them as optional and defaults a missing one to null, so a response from an extractor-1 parser still parses, and the consumer's extractor-version check decides what to do with it (Plan 7 retries until parser and engine agree). Older clients drop the unknown keys. The extractor bump is required because the same input now yields different output. Plan 7 pins the extractor version it accepts and moves its link facts to version 2 with it, and Plan 8 reads queue context only from version-2 facts.

## Review Focus

1. **A code file has CRLF endings, form feeds, U+2028, a BOM or leading blank lines.** The stored text, `codeLayout` and `/code-structure` line numbers must all agree with `text.split("\n")`. Tests: Task 2, `line numbers count only newline characters`; Task 6, `code files come back byte-for-byte`.
2. **A definition is larger than `chunkSize`, or a minified file is one 300 KB line.** Every character must still land in a chunk, and no chunk may exceed the token cap. Tests: Task 9, `an oversized definition splits at its members, then by lines` and `a minified one-line file keeps every character under the token cap`.
3. **The code doesn't parse**, for example an unfinished edit or a redaction marker in the middle of an expression. The endpoint returns 200 with what it could extract and `hasErrors: true`, never a 500. Test: Task 2, `a file with syntax errors still yields its other definitions`.
4. **There is no usable layout.** This covers an older parser image, an unsupported language, or redaction changing the line count. Chunks must be exactly what today's chunker makes. Test: Task 9, `without a usable code layout, chunks are exactly today's`.
5. **The markdown is unchanged but code chunking now differs.** Code documents must re-chunk on the next sync, while prose documents keep their hash and are not re-embedded. Test: Task 10, `a code document's hash carries the content tag; prose hashes are unchanged`.

---

### Task 1: Pinned grammars and the language registry

**Files:**

- Modify: `services/parser-py/requirements.txt` (the seven pins, under a comment that names the `GRAMMAR_VERSIONS` guard), `services/parser-py/app/models.py` (add `CodeLanguage`)
- Create: `services/parser-py/app/code/__init__.py`, `services/parser-py/app/code/languages.py`
- Test: `services/parser-py/tests/test_code_languages.py`

**Interfaces:**

- Produces:
  - In `app/models.py`: `CodeLanguage = Literal["typescript", "tsx", "javascript", "python", "java", "csharp", "go"]`
  - In `app/code/languages.py`:
    - `CODE_LANGUAGES: tuple[CodeLanguage, ...]` in that order
    - `language_for_filename(filename: str | None) -> CodeLanguage | None`, using the suffix table in the contract
    - `GRAMMAR_VERSIONS: dict[str, str]`, mapping each distribution name to its pinned version
    - `EXTRACTOR_VERSION = 1`
    - `ts_language(language: CodeLanguage) -> tree_sitter.Language`, `lru_cache`d. It uses `tree_sitter_typescript.language_typescript()` and `.language_tsx()`, and `.language()` for `tree_sitter_javascript`, `tree_sitter_python`, `tree_sitter_java`, `tree_sitter_c_sharp` and `tree_sitter_go`.
    - `parse_tree(text: str, language: CodeLanguage) -> tree_sitter.Tree`: `Parser(ts_language(language)).parse(text.encode("utf-8"))`. A lone surrogate raises `UnicodeEncodeError`, and callers map that to 422.
    - `line_count(text: str) -> int`

- [ ] **Step 1: Write the failing tests**

```python
def test_suffixes_map_to_languages():
    assert language_for_filename("src/A.TS") == "typescript"
    assert language_for_filename("types/index.d.ts") == "typescript"
    assert language_for_filename("App.tsx") == "tsx"
    assert language_for_filename("x.cjs") == "javascript"
    assert language_for_filename("stubs.pyi") == "python"
    assert language_for_filename("Repo.cs") == "csharp"
    assert language_for_filename("README.md") is None
    assert language_for_filename("Dockerfile") is None
    assert language_for_filename(None) is None

@pytest.mark.parametrize("language,snippet", [
    ("typescript", "let a: number = 1;"), ("tsx", "const e = <div/>;"),
    ("javascript", "const a = 1;"), ("python", "a = 1\n"),
    ("java", "class A {}"), ("csharp", "class A {}"), ("go", "package a\n"),
])
def test_every_grammar_loads_and_parses(language, snippet):
    assert not parse_tree(snippet, language).root_node.has_error

def test_installed_grammars_match_the_pins():
    for dist, version in GRAMMAR_VERSIONS.items():
        assert importlib.metadata.version(dist) == version, (
            f"{dist} changed: review the extraction output, bump EXTRACTOR_VERSION, update GRAMMAR_VERSIONS")

def test_line_count_counts_newlines_only():
    assert line_count("a\r\nb\fc\u2028d\n") == 3
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd services/parser-py && pip install -r requirements-dev.txt && python -m pytest tests/test_code_languages.py -v`
Expected: FAIL (`ModuleNotFoundError: app.code`)

- [ ] **Step 3: Add the pins and implement `app/code/languages.py`**

If the core refuses a grammar's ABI, it raises `ValueError` when the `Language` is built. In that case, pin that grammar's newest release the core accepts, and update `requirements.txt` and `GRAMMAR_VERSIONS` together.

- [ ] **Step 4: Run them to verify they pass**

Run: same as Step 2, then `python -m pytest tests/ -v`
Expected: PASS, with the existing suites still green

- [ ] **Step 5: Confirm the image still builds with no compiler**

Run: `docker build -t rag-parser:code-structure services/parser-py && docker run --rm rag-parser:code-structure python -c "import tree_sitter, tree_sitter_c_sharp; print(tree_sitter.Language(tree_sitter_c_sharp.language()).abi_version)"`
Expected: the build succeeds without a source build of any `tree-sitter*` package, and an ABI version prints

- [ ] **Step 6: Commit**

```bash
git add services/parser-py/requirements.txt services/parser-py/app/models.py services/parser-py/app/code/__init__.py services/parser-py/app/code/languages.py services/parser-py/tests/test_code_languages.py
git commit -m "feat(parser): pinned tree-sitter grammars and the code language registry"
```

### Task 2: Definitions, qualified names and line ranges

**Files:**

- Create: `services/parser-py/app/code/queries/javascript.scm`, `typescript.scm`, `python.scm`, `java.scm`, `csharp.scm`, `go.scm`; `services/parser-py/app/code/extract.py`
- Modify: `services/parser-py/app/models.py` (structure models)
- Test: `services/parser-py/tests/test_code_definitions.py`

**Interfaces:**

- Consumes: Task 1 (`CodeLanguage`, `parse_tree`, `ts_language`, `line_count`, `EXTRACTOR_VERSION`).
- Produces:
  - In `app/models.py`, all `_CamelModel` and matching the contract:
    - Aliases: `DefinitionKind`, `ReferenceKind`, `LiteralShape`
    - Models: `CodeDefinition`, `CodeReference`, `CodeImport`, `CodeLiteral`, `CodeStructure`
  - In `app/code/extract.py`:
    - `query_for(language: CodeLanguage) -> tree_sitter.Query`, `lru_cache`d. `typescript` and `tsx` compile `javascript.scm` followed by `typescript.scm`; every other language compiles its own file.
    - `extract_code_structure(text: str, language: CodeLanguage) -> CodeStructure`. Runs the query with `QueryCursor(query).matches(tree.root_node)`. This task fills `definitions`, `lineCount` and `hasErrors` (from `root_node.has_error`), and leaves the other lists empty.

**Query capture convention (my call; spec §16).**

- The files are ours, adapted from each grammar's upstream `queries/tags.scm` at the pinned tag.
- Each definition pattern captures `@definition.<kind>` on the node whose range is the definition. That node includes decorators, annotations and an enclosing `export` statement, so `export const helper = () => …` spans the whole statement. The same match captures the identifier as `@name`, and a Go method also captures `@receiver`.
- Don't use JSX node types: `javascript.scm` must also compile against the non-TSX TypeScript grammar.
- A wrapped definition can match twice: once inside its `decorated_definition` or `export_statement`, and once bare. De-duplicate definitions on the `@name` node's `start_byte`, keeping the widest range. Skip unnamed definitions.
- Interface members (TS method signatures, Java and C# interface methods, Go interface methods) are `method` definitions.
- Containment uses byte ranges, not lines.

- [ ] **Step 1: Write the failing tests** (helper `defs(s) = {(d.kind, d.qualified_name, d.line_start, d.line_end) for d in s.definitions}`)

```python
def test_python_definitions():
    src = ("import os\n\n\n@dataclass\nclass Repo(Base):\n    def get(self, id):\n        return self.cache.lookup(id)\n\n"
           "    class Inner:\n        pass\n\ndef load():\n    def inner():\n        return Repo()\n    return inner()\n")
    assert defs(extract_code_structure(src, "python")) == {
        ("class", "Repo", 4, 10), ("method", "Repo.get", 6, 7), ("class", "Repo.Inner", 9, 10),
        ("function", "load", 12, 15), ("function", "load.inner", 13, 14)}

def test_typescript_definitions():
    src = ("export interface Store { get(id: string): Item; }\n\nexport class Repo extends Base implements Store {\n"
           "  get(id: string): Item {\n    return this.cache.lookup(id);\n  }\n}\n\nexport function load(): Repo {\n"
           "  return new Repo();\n}\nexport const helper = (x: number) => fetch(\"/v1/sources\");\ntype Alias = string;\nenum Color { Red }\n")
    assert {("interface", "Store", 1, 1), ("method", "Store.get", 1, 1), ("class", "Repo", 3, 7),
            ("method", "Repo.get", 4, 6), ("function", "load", 9, 11), ("function", "helper", 12, 12),
            ("type", "Alias", 13, 13), ("enum", "Color", 14, 14)} == defs(extract_code_structure(src, "typescript"))

def test_tsx_files_use_the_tsx_grammar():
    s = extract_code_structure("export function App() { return <div>{load()}</div>; }\n", "tsx")
    assert not s.has_errors and ("function", "App", 1, 1) in defs(s)

def test_java_definitions():
    src = ("package com.acme.api;\n\npublic class Repo extends Base {\n    public Item get(String id) {\n"
           "        return cache.lookup(id);\n    }\n    interface Listener { void on(Item i); }\n    enum Mode { A, B }\n}\n")
    assert defs(extract_code_structure(src, "java")) == {
        ("class", "Repo", 3, 9), ("method", "Repo.get", 4, 6), ("interface", "Repo.Listener", 7, 7),
        ("method", "Repo.Listener.on", 7, 7), ("enum", "Repo.Mode", 8, 8)}

def test_csharp_definitions_ignore_the_namespace():
    src = ("namespace Acme.Api\n{\n    public class Repo : Base\n    {\n        public Item Get(string id) => cache.Lookup(id);\n"
           "        public struct Key { }\n    }\n    public record Order(string Id);\n}\n")
    assert defs(extract_code_structure(src, "csharp")) == {
        ("class", "Repo", 3, 7), ("method", "Repo.Get", 5, 5), ("struct", "Repo.Key", 6, 6), ("class", "Order", 8, 8)}

def test_go_methods_are_qualified_by_receiver():
    src = ("package api\n\ntype Server struct{ mux int }\n\ntype Handler interface{ Serve() }\n\n"
           "func (s *Server) Start(addr string) error {\n\treturn nil\n}\n\nfunc New() *Server { return &Server{} }\n")
    assert defs(extract_code_structure(src, "go")) == {
        ("struct", "Server", 3, 3), ("interface", "Handler", 5, 5), ("method", "Handler.Serve", 5, 5), ("method", "Server.Start", 7, 9), ("function", "New", 11, 11)}

def test_javascript_definitions():
    src = "class Widget extends Base {\n  render() { return h(\"div\"); }\n}\n\nfunction make() { return new Widget(); }\n"
    assert defs(extract_code_structure(src, "javascript")) == {
        ("class", "Widget", 1, 3), ("method", "Widget.render", 2, 2), ("function", "make", 5, 5)}

def test_line_numbers_count_only_newline_characters():
    src = "\n\n# a\fb \u2028 c\r\ndef f():\r\n    return 1\r\n"
    s = extract_code_structure(src, "python")
    assert defs(s) == {("function", "f", 4, 5)} and s.line_count == len(src.split("\n"))

def test_a_file_with_syntax_errors_still_yields_its_other_definitions():
    s = extract_code_structure("def broken(:\n    pass\n\ndef ok():\n    x = [REDACTED-SSN] +\n    return 1\n", "python")
    assert s.has_errors and any(d.qualified_name == "ok" for d in s.definitions)

@pytest.mark.parametrize("language", CODE_LANGUAGES)
def test_every_query_compiles(language):
    assert query_for(language).pattern_count > 0
```

- [ ] **Step 2: Run them to verify they fail**

Run: `python -m pytest tests/test_code_definitions.py -v`
Expected: FAIL (`ModuleNotFoundError: app.code.extract`)

- [ ] **Step 3: Write the six query files and implement `extract_code_structure`**

Build the qualified names from a stack over definitions sorted by `start_byte`. Name text is `node.text.decode("utf-8")`; skip a name over 512 characters.

- [ ] **Step 4: Run them to verify they pass**

Run: same as Step 2
Expected: PASS, including all seven `test_every_query_compiles` cases

- [ ] **Step 5: Commit**

```bash
git add services/parser-py/app/code/queries services/parser-py/app/code/extract.py services/parser-py/app/models.py services/parser-py/tests/test_code_definitions.py
git commit -m "feat(parser): tree-sitter definitions with qualified names and line ranges"
```

### Task 3: References and imports

**Files:**

- Modify: the six query files, `services/parser-py/app/code/extract.py`
- Test: `services/parser-py/tests/test_code_references.py`

**Interfaces:**

- Consumes: Task 2.
- Produces: `extract_code_structure` now also fills `references` and `imports`, as the contract specifies.

**Captures:**

- References: `@reference.call` or `@reference.type`, with `@name` and an optional `@qualifier`.
- Imports: `@import` on the statement, with `@import.module` plus optional `@import.name`, `@import.alias`, `@import.default` (the local name of a default import, which gives `name: "default"`) and `@import.wildcard` (which gives `name: "*"`).
- A CommonJS `require("x")` call is reported as an import, never as a call reference. Its alias is the bound identifier when the declarator binds a plain identifier.
- De-duplicate references on `(start_byte of @name, kind)`.

- [ ] **Step 1: Write the failing tests** (helpers `refs(s) = {(r.kind, r.name, r.qualifier, r.line, r.enclosing) for r in s.references}`, `imps(s) = [(i.module, i.name, i.alias, i.line) for i in s.imports]`)

```python
def test_typescript_references_and_imports():
    src = ('import { readFile as rf } from "node:fs/promises";\nimport * as path from "path";\nimport React from "react";\n'
           "class Repo extends Base implements Store {\n  get(id: string): Item {\n    return this.cache.lookup(id);\n  }\n}\n"
           "function load(): Repo {\n  return new Repo();\n}\n")
    s = extract_code_structure(src, "typescript")
    assert imps(s) == [("node:fs/promises", "readFile", "rf", 1), ("path", None, "path", 2), ("react", "default", "React", 3)]
    assert {("type", "Base", None, 4, "Repo"), ("type", "Store", None, 4, "Repo"), ("type", "Item", None, 5, "Repo.get"),
            ("call", "lookup", "this.cache", 6, "Repo.get"), ("type", "Repo", None, 9, "load"),
            ("call", "Repo", None, 10, "load")} <= refs(s)

def test_javascript_require_is_an_import_not_a_call():
    s = extract_code_structure('const fs = require("fs");\nimport def, { a as b } from "./mod.js";\nfs.readFile();\n', "javascript")
    assert imps(s) == [("fs", None, "fs", 1), ("./mod.js", "default", "def", 2), ("./mod.js", "a", "b", 2)]
    assert ("call", "readFile", "fs", 3, None) in refs(s) and not any(r.name == "require" for r in s.references)

def test_python_references_and_imports():
    src = ("import os.path as osp\nfrom .models import Item, Store as S\nfrom x import *\n\n"
           "class Repo(Base):\n    def get(self, id) -> Item:\n        return self.cache.lookup(osp.join(id))\n")
    s = extract_code_structure(src, "python")
    assert imps(s) == [("os.path", None, "osp", 1), (".models", "Item", None, 2), (".models", "Store", "S", 2), ("x", "*", None, 3)]
    assert {("type", "Base", None, 5, "Repo"), ("type", "Item", None, 6, "Repo.get"),
            ("call", "lookup", "self.cache", 7, "Repo.get"), ("call", "join", "osp", 7, "Repo.get")} <= refs(s)

def test_java_imports():
    s = extract_code_structure("import java.util.List;\nimport static com.acme.util.Strings.trim;\nimport com.acme.model.*;\nclass A {}\n", "java")
    assert imps(s) == [("java.util", "List", None, 1), ("com.acme.util.Strings", "trim", None, 2), ("com.acme.model", "*", None, 3)]

def test_csharp_usings_and_calls():
    s = extract_code_structure("using System.Text;\nusing Http = System.Net.Http;\nclass Repo : Base {\n    Item Get(string id) => cache.Lookup(id);\n}\n", "csharp")
    assert imps(s) == [("System.Text", None, None, 1), ("System.Net.Http", None, "Http", 2)]
    assert {("type", "Base", None, 3, "Repo"), ("call", "Lookup", "cache", 4, "Repo.Get")} <= refs(s)

def test_go_imports_and_qualified_calls():
    src = ('package api\n\nimport (\n\t"fmt"\n\th "net/http"\n)\n\ntype Server struct{ mux *h.ServeMux }\n\n'
           'func (s *Server) Start(addr string) error {\n\tfmt.Println("starting")\n\treturn h.ListenAndServe(addr, nil)\n}\n')
    s = extract_code_structure(src, "go")
    assert imps(s) == [("fmt", None, None, 4), ("net/http", None, "h", 5)]
    assert {("type", "ServeMux", "h", 8, "Server"), ("call", "Println", "fmt", 11, "Server.Start"),
            ("call", "ListenAndServe", "h", 12, "Server.Start")} <= refs(s)

def test_a_complex_receiver_has_no_qualifier():
    s = extract_code_structure("getClient().send()\n", "python")
    assert ("call", "send", None, 1, None) in refs(s)
```

- [ ] **Step 2: Run them to verify they fail**

Run: `python -m pytest tests/test_code_references.py -v`
Expected: FAIL (empty `references` and `imports`)

- [ ] **Step 3: Extend the queries and `extract_code_structure`**

- [ ] **Step 4: Run them to verify they pass**

Run: `python -m pytest tests/test_code_references.py tests/test_code_definitions.py -v`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add services/parser-py/app/code/queries services/parser-py/app/code/extract.py services/parser-py/tests/test_code_references.py
git commit -m "feat(parser): references and imports in the code structure"
```

### Task 4: Literals and caps

**Files:**

- Modify: the six query files, `services/parser-py/app/code/extract.py`
- Test: `services/parser-py/tests/test_code_literals.py`

**Interfaces:**

- Consumes: Tasks 2–3.
- Produces:
  - In `app/code/extract.py`: `MAX_DEFINITIONS = 5_000`, `MAX_REFERENCES = 30_000`, `MAX_IMPORTS = 2_000`, `MAX_LITERALS = 5_000`, `MAX_LITERAL_CHARS = 2_048`.
  - `extract_code_structure` fills `literals` and sets `truncated`.

**Literal rules:**

- Capture `@literal` on each language's string node.
- Skip a literal inside an `@import` node, and a literal with an interpolation child. The interpolation node types live in a per-language set in `extract.py`: `template_substitution` (JS/TS), `interpolation` (Python), `interpolation` and `interpolated_string_expression` (C#).
- Classify by the contract's shape rules, in order.

- [ ] **Step 1: Write the failing tests**

```python
def lits(s): return [(l.value, l.shape, l.line) for l in s.literals]

def test_literal_shapes():
    src = ('import x from "lib-name";\nconst a = "https://api.example.com/v1";\nconst b = "/v1/sources/{id}";\n'
           'const c = "orders.created";\nconst d = "hi there";\nconst e = `/v1/${id}`;\nconst f = "x";\n')
    assert lits(extract_code_structure(src, "typescript")) == [
        ("https://api.example.com/v1", "url", 2), ("/v1/sources/{id}", "route", 3), ("orders.created", "name", 4)]

def test_python_fstrings_and_multiline_strings_are_skipped():
    src = 'a = f"/v1/{x}"\nb = """/v1\n/x"""\nc = "user_accounts"\n'
    assert lits(extract_code_structure(src, "python")) == [("user_accounts", "name", 4)]

def test_overlong_literals_are_skipped():
    assert lits(extract_code_structure('q = "/' + "a" * 2_048 + '"\n', "python")) == []

def test_lists_are_capped_in_source_order():
    s = extract_code_structure("f()\n" * (MAX_REFERENCES + 1), "python")
    assert len(s.references) == MAX_REFERENCES and s.truncated and s.references[-1].line == MAX_REFERENCES

def test_an_uncapped_file_is_not_truncated():
    assert not extract_code_structure("f()\n", "python").truncated
```

- [ ] **Step 2: Run them to verify they fail**

Run: `python -m pytest tests/test_code_literals.py -v`
Expected: FAIL

- [ ] **Step 3: Implement the literals and caps**

- [ ] **Step 4: Run them to verify they pass**

Run: `python -m pytest tests/ -v`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add services/parser-py/app/code/queries services/parser-py/app/code/extract.py services/parser-py/tests/test_code_literals.py
git commit -m "feat(parser): route, URL and name literals with per-list caps"
```

### Task 5: The `POST /code-structure` endpoint and the OpenAPI snapshot

**Files:**

- Modify: `services/parser-py/app/models.py` (`CodeStructureRequest`, `CodeStructureResponse`), `services/parser-py/app/main.py` (the endpoint; `FastAPI(..., version="0.2.0")`), `services/parser-py/app/code/extract.py` (`max_code_bytes`), `services/parser-py/README.md` (API section), `services/parser-py/AGENTS.md`
- Create: `services/parser-py/scripts/export_openapi.py`, `services/parser-py/openapi.json`
- Test: `services/parser-py/tests/test_code_structure_endpoint.py`, `services/parser-py/tests/test_openapi_snapshot.py`

**Interfaces:**

- Consumes: Tasks 1–4; `require_parser_token` in `app/main.py`.
- Produces:
  - `class CodeStructureRequest(_CamelModel)`: `text: str`, `language: CodeLanguage | None = None`, `filename: str | None = None`. A `model_validator(mode="after")` raises when both optional fields are `None`.
  - `class CodeStructureResponse(_CamelModel)`: `schema_version: Literal[1] = 1`, `code_structure: CodeStructure | None`
  - `max_code_bytes() -> int`: reads `PARSER_MAX_CODE_BYTES` on every call (as `PARSER_SECRET` is read), default `2_097_152`
  - `@app.post("/code-structure", response_model=CodeStructureResponse, response_model_by_alias=True) async def code_structure(body: CodeStructureRequest, _auth: None = Depends(require_parser_token)) -> CodeStructureResponse`. The language is `body.language or language_for_filename(body.filename)`. Byte cap → 413. `UnicodeEncodeError` → 422 `"text is not valid Unicode"`. Extraction runs under `run_in_threadpool`.
  - `scripts/export_openapi.py`: run as `python -m scripts.export_openapi` from `services/parser-py`. Writes `openapi.json` as `json.dumps(app.openapi(), indent=2, sort_keys=True)` plus a trailing newline.

- [ ] **Step 1: Write the failing tests**

```python
def _post(body, token=None):
    return client.post("/code-structure", json=body, headers={"X-Parser-Token": token} if token else {})

def test_returns_a_camel_case_code_structure():
    r = _post({"text": "def f():\n    return g()\n", "filename": "a.py"})
    assert r.status_code == 200 and r.json()["schemaVersion"] == 1
    cs = r.json()["codeStructure"]
    assert cs["language"] == "python" and cs["extractorVersion"] == 1 and cs["lineCount"] == 3
    assert cs["definitions"][0] == {"kind": "function", "name": "f", "qualifiedName": "f", "lineStart": 1, "lineEnd": 2}
    assert cs["references"][0] == {"kind": "call", "name": "g", "qualifier": None, "line": 2, "enclosing": "f"}

def test_language_wins_over_filename():
    assert _post({"text": "x = 1\n", "language": "python", "filename": "a.go"}).json()["codeStructure"]["language"] == "python"

def test_an_unsupported_filename_gives_null():
    assert _post({"text": "puts 1", "filename": "a.rb"}).json() == {"schemaVersion": 1, "codeStructure": None}

def test_neither_language_nor_filename_is_422():
    assert _post({"text": "x"}).status_code == 422

def test_an_unknown_language_value_is_422():
    assert _post({"text": "x", "language": "rust"}).status_code == 422

def test_a_lone_surrogate_is_422_not_500():
    r = client.post("/code-structure", content=b'{"text": "a = \\"\\ud800\\"", "language": "python"}',
                    headers={"content-type": "application/json"})
    assert r.status_code == 422

def test_text_over_the_cap_is_413(monkeypatch):
    monkeypatch.setenv("PARSER_MAX_CODE_BYTES", "10")
    assert _post({"text": "x = 12345678\n", "language": "python"}).status_code == 413

def test_the_token_is_required_when_a_secret_is_set(monkeypatch):
    monkeypatch.setenv("PARSER_SECRET", "s3cr3t")
    assert _post({"text": "x", "language": "python"}).status_code == 401
    assert _post({"text": "x", "language": "python"}, token="s3cr3t").status_code == 200
```

`tests/test_openapi_snapshot.py`, `test_the_committed_openapi_document_is_current`: `json.load(open("openapi.json")) == json.loads(json.dumps(app.openapi()))`. On failure, the message says to run `python -m scripts.export_openapi`.

- [ ] **Step 2: Run them to verify they fail**

Run: `python -m pytest tests/test_code_structure_endpoint.py tests/test_openapi_snapshot.py -v`
Expected: FAIL (404 on `/code-structure`; `openapi.json` missing)

- [ ] **Step 3: Implement the models, the endpoint and the export script; generate the snapshot**

Run `python -m scripts.export_openapi` last.

- [ ] **Step 4: Run them to verify they pass**

Run: `python -m pytest tests/ -v`
Expected: PASS

- [ ] **Step 5: Document the endpoint**

- `README.md`: a `### POST /code-structure` section with the request, the responses and one example response.
- `AGENTS.md`, new bullets:
  - the redaction boundary: `/parse` may return line ranges only;
  - the line rule: `split("\n")`, never `splitlines()`;
  - when to bump `EXTRACTOR_VERSION` and `GRAMMAR_VERSIONS`, and what to do on a red dependabot grammar PR;
  - the query capture convention;
  - re-exporting `openapi.json` after any model change.

- [ ] **Step 6: Commit**

```bash
git add services/parser-py/app/models.py services/parser-py/app/main.py services/parser-py/app/code/extract.py services/parser-py/scripts/export_openapi.py services/parser-py/openapi.json services/parser-py/tests/test_code_structure_endpoint.py services/parser-py/tests/test_openapi_snapshot.py services/parser-py/README.md services/parser-py/AGENTS.md
git commit -m "feat(parser): versioned POST /code-structure endpoint and committed OpenAPI snapshot"
```

### Task 6: The verbatim code route on `/parse`, with `codeLayout`

**Files:**

- Create: `services/parser-py/app/code/layout.py`, `services/parser-py/app/code/parse_code.py`
- Modify: `services/parser-py/app/models.py` (`ChunkBoundary`, `CodeLayout`; `ParsedDocument.code_layout: CodeLayout | None = None`), `services/parser-py/app/main.py` (route code files before the spreadsheet branch), `services/parser-py/openapi.json` (re-export), `docs/architecture/ARCHITECTURE.md` ("Parser sidecar" section: a "Code files" bullet and a `/code-structure` bullet), `env.example` (a commented `# PARSER_MAX_CODE_BYTES=2097152` with one line of explanation, beside the OCR settings)
- Test: `services/parser-py/tests/test_parse_code.py`

**Interfaces:**

- Consumes: Tasks 1–5.
- Produces:
  - `chunk_boundaries(definitions: list[CodeDefinition]) -> list[ChunkBoundary]`, with the contract's `CodeLayout` rules
  - `code_layout(text: str, language: CodeLanguage) -> CodeLayout`
  - `parse_code_file(raw: bytes, fname: str, mime: str) -> ParsedDocument | None`. It returns `None` (so the caller falls through to today's routing) when `language_for_filename(fname)` is `None`, the bytes aren't strict UTF-8, or the text contains `\x00`. Otherwise:
    - `markdown` is the decoded text, byte for byte, with only a leading U+FEFF removed;
    - `title` is `Path(fname).name`;
    - `tables` is `[]`;
    - `metadata` is `{"parser": "code", "mime_type": mime, "source_filename": fname, "code_language": language}`;
    - `code_layout` is `code_layout(...)`, or `None` when the text exceeds `max_code_bytes()`.
  - `/parse` calls it through `run_in_threadpool` before the spreadsheet branch.

- [ ] **Step 1: Write the failing tests** (use `_post(content, filename, mime)` as in `test_parse_formats.py`. Helper `record_markitdown(monkeypatch)` replaces `app.parsing._markitdown.convert` with a stub that appends each path to a list and returns `SimpleNamespace(text_content="# x", title=None)`, then returns the list.)

```python
def test_code_files_come_back_byte_for_byte():
    src = "\n\n# header\r\ndef f():\r\n    return 1\f\n\u2028\n"
    body = _post(src.encode(), "pkg/mod.py", "application/octet-stream").json()
    assert body["markdown"] == src and body["title"] == "mod.py"
    assert body["metadata"]["parser"] == "code" and body["metadata"]["code_language"] == "python"
    assert body["codeLayout"]["lineCount"] == len(src.split("\n"))

def test_a_bom_is_removed_without_moving_lines():
    body = _post("\ufeffexport function a() {}\n".encode(), "a.ts", "text/plain").json()
    assert body["markdown"] == "export function a() {}\n" and body["codeLayout"]["chunkBoundaries"] == [{"lineStart": 1, "lineEnd": 1}]

def test_chunk_boundaries_carry_line_numbers_only():
    src = "class A:\n    def a(self):\n        pass\n\n    def b(self):\n        pass\n\ndef c():\n    def d():\n        pass\n"
    layout = _post(src.encode(), "a.py", "text/x-python").json()["codeLayout"]
    assert layout["chunkBoundaries"] == [{"lineStart": 1, "lineEnd": 6}, {"lineStart": 2, "lineEnd": 3},
                                         {"lineStart": 5, "lineEnd": 6}, {"lineStart": 8, "lineEnd": 10}]
    assert set(layout) == {"language", "extractorVersion", "lineCount", "chunkBoundaries"}

def test_partially_overlapping_ranges_keep_only_the_first():
    layout = _post(b"function a() {\n}  function b() {\n}\n", "a.js", "text/javascript").json()["codeLayout"]
    assert layout["chunkBoundaries"] == [{"lineStart": 1, "lineEnd": 2}]

def test_uppercase_suffixes_route_as_code():
    assert _post(b"x = 1\n", "A.PY", "text/plain").json()["metadata"]["parser"] == "code"

def test_non_utf8_or_nul_bytes_fall_through_to_the_general_path(monkeypatch):
    calls = record_markitdown(monkeypatch)
    _post(b"x = '\xff'\n", "a.py", "text/plain"); _post(b"x = 1\x00\n", "b.py", "text/plain")
    assert len(calls) == 2

def test_prose_files_are_untouched(monkeypatch):
    calls = record_markitdown(monkeypatch)
    _post(b"# Title\n", "a.md", "text/markdown")
    assert len(calls) == 1

def test_an_oversized_code_file_keeps_its_text_without_a_layout(monkeypatch):
    monkeypatch.setenv("PARSER_MAX_CODE_BYTES", "4")
    body = _post(b"x = 12345\n", "a.py", "text/plain").json()
    assert body["markdown"] == "x = 12345\n" and body["codeLayout"] is None
```

- [ ] **Step 2: Run them to verify they fail**

Run: `python -m pytest tests/test_parse_code.py -v`
Expected: FAIL (`codeLayout` missing; markdown stripped by the general path)

- [ ] **Step 3: Implement `layout.py`, `parse_code.py` and the route; re-export `openapi.json`**

- [ ] **Step 4: Run the whole parser suite**

Run: `python -m pytest tests/ -v`
Expected: PASS, including the snapshot test and the existing format, auth and `.xls` suites

- [ ] **Step 5: Check both endpoints in the real image**

Run: `docker build -t rag-parser:code-structure services/parser-py && docker run -d --rm -p 127.0.0.1:8001:8000 --name rp-cs rag-parser:code-structure`. Then:

- `curl -s -F file=@services/parser-py/app/code/extract.py -F filename=extract.py localhost:8001/parse | python -c "import json,sys; d=json.load(sys.stdin); print(d['metadata']['parser'], len(d['codeLayout']['chunkBoundaries']))"`
- `curl -s -H 'content-type: application/json' -d '{"text":"def f():\n    g()\n","language":"python"}' localhost:8001/code-structure`
- `docker stop rp-cs`

Expected: `code` and a non-zero count; a `codeStructure` with `f` and a call to `g`.

- [ ] **Step 6: Commit**

```bash
git add services/parser-py/app/code/layout.py services/parser-py/app/code/parse_code.py services/parser-py/app/models.py services/parser-py/app/main.py services/parser-py/openapi.json services/parser-py/tests/test_parse_code.py docs/architecture/ARCHITECTURE.md env.example
git commit -m "feat(parser): verbatim code route on /parse with line-range code layout"
```

If a hook refuses the `env.example` edit, leave that file out, commit the rest, and tell the owner.

### Task 7: The contract in `@rag/core` and `HttpParserClient.codeStructure`

**Files:**

- Modify:
  - `package.json`: `gen:parser-types` becomes `openapi-typescript services/parser-py/openapi.json -o packages/core/src/parser-types.generated.ts`
  - `packages/core/src/parser-types.generated.ts`: regenerated
  - `packages/core/src/types.ts`: `ParsedDocumentSchema` gains `codeLayout: CodeLayoutSchema.nullish()`
  - `packages/core/src/interfaces.ts`: adds `CodeStructureExtractor`
  - `packages/core/src/index.ts`: exports `./code-structure.js`
  - `packages/rag/src/parser/parser-client.ts`
  - `packages/core/AGENTS.md` and `docs/agents/operations.md`: types are generated from the committed snapshot
- Create: `packages/core/src/code-structure.ts`
- Test: `packages/core/src/code-structure.test.ts`, `packages/rag/src/parser/parser-client.test.ts` (add cases)

**Interfaces:**

- Consumes: `services/parser-py/openapi.json` (Tasks 5–6).
- Produces, in `@rag/core`:
  - `type CodeLanguage = components["schemas"]["CodeStructure"]["language"]`
  - `CODE_LANGUAGES = ["typescript", "tsx", "javascript", "python", "java", "csharp", "go"] as const`, with a compile-time check that it covers `CodeLanguage` exactly
  - `type CodeStructure`, `CodeDefinition`, `CodeReference`, `CodeImport`, `CodeLiteral`, `CodeLayout`, `ChunkBoundary` and `CodeStructureRequest`, each `= components["schemas"]["<same name>"]`
  - `CODE_STRUCTURE_SCHEMA_VERSION = 1`
  - `CodeLayoutSchema` and `CodeStructureResponseSchema` (Zod; integers `.int()`, line numbers `.min(1)`, `schemaVersion: z.literal(1)`), each with an assignability drift guard like `_ParsedDocAssignable` in `types.ts`
  - `interface CodeStructureExtractor { codeStructure(input: CodeStructureRequest): Promise<CodeStructure | null> }`
- Produces, in `@rag/rag`:
  - `HttpParserClient implements Parser, CodeStructureExtractor`
  - `codeStructure` posts JSON to `${baseUrl}/code-structure` with the same token header and timeouts as `parse`
  - A status ≥ 400 throws `ParserError("Parser returned <status>", new Error(body.slice(0, 500)))`, as `parse` does, so no response text reaches `.message`
  - A response failing `CodeStructureResponseSchema`, including an unknown `schemaVersion`, throws `ParserError`
  - `parse` now passes `codeLayout` through when present

- [ ] **Step 1: Write the failing tests**

- `code-structure.test.ts`:
  - `accepts a v1 response and a null codeStructure`
  - `rejects schemaVersion 2`
  - `rejects a definition with lineStart 0`
  - `ParsedDocumentSchema accepts a codeLayout and its absence`
  - `CODE_LANGUAGES lists every generated language`
- `parser-client.test.ts`:
  - `codeStructure posts JSON with the token header` (assert URL, `content-type: application/json` and body)
  - `codeStructure returns null for an unsupported language`
  - `codeStructure throws ParserError on 413 without the body in its message`
  - `codeStructure throws ParserError on an unknown schemaVersion`
  - `parse passes codeLayout through`

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/core test -- code-structure && pnpm --filter @rag/rag test -- parser-client`
Expected: FAIL (module `./code-structure.js` not found)

- [ ] **Step 3: Regenerate the types and implement**

Run `pnpm gen:parser-types` first.

- [ ] **Step 4: Run them to verify they pass**

Run: `pnpm --filter @rag/core build && pnpm --filter @rag/core test && pnpm --filter @rag/rag test -- parser-client && pnpm typecheck`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add package.json packages/core/src/parser-types.generated.ts packages/core/src/code-structure.ts packages/core/src/code-structure.test.ts packages/core/src/types.ts packages/core/src/interfaces.ts packages/core/src/index.ts packages/core/AGENTS.md docs/agents/operations.md packages/rag/src/parser/parser-client.ts packages/rag/src/parser/parser-client.test.ts
git commit -m "feat(core): code structure contract and HttpParserClient.codeStructure"
```

### Task 8: Redaction keeps the line count

Spec §4 requires that the redaction pack never adds or removes lines in code. Today it can: the default pack's `ssn` and `ein` patterns use `[-\s]`, which matches `\n`, and the mask that replaces the match has no newline.

**Files:**

- Modify: `packages/core/src/content-safety.ts` (`applyRedaction`, the `parts.push(..., mask(span.token))` line)
- Test: `packages/core/src/content-safety-parsed.test.ts` (add cases)

**Interfaces:**

- Produces: `applyRedaction` appends `"\n".repeat(n)` after each span's mask, where `n` counts the `\n` characters in `text.slice(span.start, span.end)`. Nothing else changes: same masks, same findings.

- [ ] **Step 1: Write the failing tests**

- `redaction keeps the line count when a match spans a newline`: a pack shaped like the test file's `ACCOUNT_PACK` (scanner id `account`, so the mask is `[REDACTED-ACCT]`) with `re: /\bACCT\s\d{6}\b/g`. `redactParsedDocument({ title: "a.py", markdown: "a = 1\nx = ACCT\n123456\nb = 2" }, pack)` gives markdown `"a = 1\nx = [REDACTED-ACCT]\n\nb = 2"`, with `split("\n").length` 4 both before and after.
- `redacting code with the default pack keeps its line count`: a 10-line code sample containing one SSN-shaped value on a single line keeps 10 lines.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/core test -- content-safety-parsed`
Expected: FAIL (3 lines instead of 4)

- [ ] **Step 3: Implement the change in `applyRedaction`**

- [ ] **Step 4: Run the core suite**

Run: `pnpm --filter @rag/core test`
Expected: PASS, with every existing redaction test unchanged

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/content-safety.ts packages/core/src/content-safety-parsed.test.ts
git commit -m "fix(core): redaction keeps the line count of what it masks"
```

### Task 9: Code-aware chunking

**Files:**

- Create: `packages/rag/src/chunking/code-layout.ts`, `packages/rag/src/chunking/code-chunker.ts`
- Modify: `packages/rag/src/chunking/composite-chunker.ts`, `packages/rag/src/index.ts`, `docs/architecture/RETRIEVAL.md` ("Chunking": a "Code" bullet)
- Test: `packages/rag/src/chunking/code-layout.test.ts`, `packages/rag/src/chunking/code-chunker.test.ts`, `packages/rag/src/chunking/composite-chunker.test.ts` (add cases)

**Interfaces:**

- Consumes: Task 7 (`CodeLayout`, `ParsedDocument.codeLayout`); `clampToTokenLimit` and `MAX_EMBEDDING_TOKENS` from `./token-clamp.js`; `withDocumentTitle`.
- Produces:
  - `usableCodeLayout(document: ParsedDocument): CodeLayout | null`. It returns the layout only when all of these hold:
    - it is present;
    - `lineCount === document.markdown.split("\n").length`;
    - every boundary has `1 ≤ lineStart ≤ lineEnd ≤ lineCount`;
    - boundaries nest or are disjoint.
  - `CODE_CHUNKING_VERSION = 1`
  - `interface CodeChunkerOptions { chunkSize: number }`
  - `chunkCode(markdown: string, layout: CodeLayout, opts: CodeChunkerOptions): Chunk[]`
  - `CompositeChunker.chunk` checks spreadsheets first, then `usableCodeLayout`. With a layout it calls `chunkCode(document.markdown, layout, { chunkSize: opts.markdown.chunkSize })`; without one, today's path runs. `withDocumentTitle` applies to both.
  - Exported from `@rag/rag`: `chunkCode`, `CODE_CHUNKING_VERSION`, `usableCodeLayout`, `type CodeChunkerOptions`.

**Algorithm for `chunkCode` (no overlap: definitions are the natural unit; my call).**

1. Split `markdown` into lines with `split("\n")`. Roots are the boundaries not contained in another; a root's children are the boundaries it contains.
2. **Segments.** Partition lines 1…N in order into segments: each root, the gap before it, and the trailing gap.
3. **Fitting.** A segment whose text fits `chunkSize` (measured with `encode` from `gpt-tokenizer`) is one piece.
4. **Oversized root with children.** Partition it the same way into its header lines, its children and the gaps between them, and apply steps 3–6 to each part.
5. **Oversized segment without children.** Split it into runs of whole lines, greedily, each fitting `chunkSize`.
6. **Oversized single line.** Split it at code-point boundaries into pieces of `chunkSize` code points, and halve any piece that still encodes to more than `chunkSize` tokens. Concatenating the pieces must reproduce the line exactly.
7. **Packing.** Pack pieces greedily in order. Join a piece to the current chunk with `"\n"` while the joined text encodes to ≤ `chunkSize` tokens; otherwise start a new chunk. Pieces from step 6 join with `""`, since they are one line.
8. **Output.** Drop chunks that are only whitespace. For each remaining chunk:
   - `text = clampToTokenLimit(joined)`;
   - `tokenCount = encode(text).length`;
   - `ordinal` runs from 0;
   - `headingPath: []`;
   - `hash = sha256("::" + text)`, the markdown chunker's formula with an empty heading path.

- [ ] **Step 1: Write the failing tests**

- `code-layout.test.ts`:
  - `returns a layout whose line count matches the markdown`
  - `returns null without a layout`
  - `returns null when redaction changed the line count`
  - `returns null for out-of-range, inverted or partially overlapping boundaries`
- `code-chunker.test.ts`, with `chunkSize: 60`; build each file from numbered lines so assertions can name them:
  - `small definitions are packed together and never split`: three 3-line functions. With room for two, chunk 1 holds functions 1–2 and chunk 2 holds function 3.
  - `an oversized definition splits at its members, then by lines`: a 40-line class with members at 2–10, 11–30 (over `chunkSize`) and 31–40. Every chunk starts at a member's first line or inside the oversized member, and none exceeds 60 tokens.
  - `every line lands in exactly one chunk, in order`: `chunks.map(c => c.text).join("\n") === markdown`, for a file with no blank-only stretch.
  - `whitespace-only chunks are dropped`
  - `a minified one-line file keeps every character under the token cap`: one 300,000-character line that includes non-ASCII characters, with no boundaries. `chunks.map(c => c.text).join("") === line`, and every `tokenCount ≤ 60`.
  - `ordinals, empty heading paths and hashes follow the markdown chunker's conventions`
- `composite-chunker.test.ts`:
  - `routes a document with a usable code layout through the code chunker, with the title line`
  - `without a usable code layout, chunks are exactly today's`: the same document with no `codeLayout`, and with a `codeLayout` whose `lineCount` is wrong, both `toEqual` the output for that document today, which is `MarkdownChunker` plus `withDocumentTitle`.
  - `spreadsheets ignore a code layout`

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/rag test -- code-layout code-chunker composite-chunker`
Expected: FAIL (modules not found)

- [ ] **Step 3: Implement `code-layout.ts`, `code-chunker.ts` and the routing**

- [ ] **Step 4: Run them to verify they pass**

Run: `pnpm --filter @rag/rag test && pnpm --filter @rag/rag typecheck`
Expected: PASS, with the existing chunker suites unchanged

- [ ] **Step 5: Commit**

```bash
git add packages/rag/src/chunking/code-layout.ts packages/rag/src/chunking/code-layout.test.ts packages/rag/src/chunking/code-chunker.ts packages/rag/src/chunking/code-chunker.test.ts packages/rag/src/chunking/composite-chunker.ts packages/rag/src/chunking/composite-chunker.test.ts packages/rag/src/index.ts docs/architecture/RETRIEVAL.md
git commit -m "feat(rag): chunk code at definition boundaries"
```

### Task 10: Code documents re-chunk without re-embedding the corpus

Bumping `CONTENT_PROCESSING_VERSION` would re-embed every document. Instead, the chunker reports a tag only for documents whose chunks depend on more than their markdown, and the tag joins the hash (my call).

**Files:**

- Create: `packages/ingestion/src/content-hash.ts`
- Modify:
  - `packages/core/src/interfaces.ts`: `Chunker` gains an optional method
  - `packages/rag/src/chunking/composite-chunker.ts`
  - `packages/ingestion/src/pipeline.ts`: the hash at step 2 (lines 583–587) becomes one call; no net lines
  - `docs/architecture/ARCHITECTURE.md`: "Inside `ingestOne`", step 6
- Test: `packages/ingestion/src/content-hash.test.ts`, `packages/rag/src/chunking/composite-chunker.test.ts` (add cases), `packages/ingestion/src/pipeline.test.ts` (add a case)

**Interfaces:**

- Consumes: Task 9 (`usableCodeLayout`, `CODE_CHUNKING_VERSION`).
- Produces:
  - In `Chunker` (`@rag/core`): `contentTag?(document: ParsedDocument): string | null`, documented as "folded into the document's content hash when this chunker's output depends on more than the markdown"
  - `CompositeChunker.contentTag(document)` returns `null` for spreadsheets and for documents without a usable layout. Otherwise it returns `` `code-chunks:v${CODE_CHUNKING_VERSION}:x${layout.extractorVersion}` ``.
  - `documentContentHash(processingVersion: number, markdown: string, contentTag: string | null): string` hashes with SHA-256 hex: `` `v${processingVersion}\n${markdown}` `` when the tag is `null`, else `` `v${processingVersion}\n${contentTag}\n${markdown}` ``.
  - `pipeline.ts` computes `documentContentHash(CONTENT_PROCESSING_VERSION, parsed.markdown, deps.chunker.contentTag?.(parsed) ?? null)`.

- [ ] **Step 1: Write the failing tests**

- `content-hash.test.ts`:
  - `a null tag gives today's hash` (equal to `sha256("v2\n" + md)`)
  - `a tag changes the hash`
- `composite-chunker.test.ts`:
  - `contentTag is null for prose and spreadsheets and names both versions for code` (`"code-chunks:v1:x1"`)
- `pipeline.test.ts`:
  - `a code document's hash carries the content tag; prose hashes are unchanged`: give `makeDeps()`'s chunker a `contentTag` returning `"code-chunks:v1:x1"`, and expect `contentHash` to be `sha256("v2\ncode-chunks:v1:x1\n# a\n\nbody")`. The existing test `hashes the markdown together with CONTENT_PROCESSING_VERSION…` must pass unchanged.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @rag/ingestion test -- content-hash pipeline && pnpm --filter @rag/rag test -- composite-chunker`
Expected: FAIL

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run the workspace checks**

Run: `pnpm -r build && pnpm -r --filter '!@rag/*e2e' run test && pnpm typecheck && pnpm lint && pnpm format:check && node scripts/check-file-sizes.mjs`
Expected: all pass; `pipeline.ts` is still ≤ 785 lines

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/interfaces.ts packages/rag/src/chunking/composite-chunker.ts packages/rag/src/chunking/composite-chunker.test.ts packages/ingestion/src/content-hash.ts packages/ingestion/src/content-hash.test.ts packages/ingestion/src/pipeline.ts packages/ingestion/src/pipeline.test.ts docs/architecture/ARCHITECTURE.md
git commit -m "feat(ingestion): code documents re-chunk through a chunker content tag"
```

### Task 11: Literal call context (U1 for Plan 8)

Plan 8 links a queue name only when the literal sits in a queue context: a known client call at a known argument, or a queue-named key. This task adds the contract's three call-context fields to `CodeLiteral` on both sides of the wire, in one commit.

Ship it in the same PR as Tasks 1–10. Task 10's content tag includes `extractorVersion`, so if this task ships later, every code document re-chunks and re-embeds once when the parser reaches extractor 2.

**Files:**

- Create: `services/parser-py/app/code/queries/javascript_only.scm`
- Modify:
  - `services/parser-py/app/code/queries/javascript.scm`, `typescript.scm`, `python.scm`, `java.scm`, `csharp.scm`, `go.scm`: the context patterns below
  - `services/parser-py/app/code/extract.py`: `query_for("javascript")` compiles `javascript.scm` followed by `javascript_only.scm`; the context pass
  - `services/parser-py/app/code/languages.py`: `EXTRACTOR_VERSION = 2`
  - `services/parser-py/app/models.py`: `CodeLiteral` gains `callee: str | None`, `arg_index: int | None` and `key: str | None`, with no defaults, so the OpenAPI document lists them as required and nullable, like `qualifier`
  - `services/parser-py/openapi.json`: re-exported
  - `services/parser-py/tests/test_code_structure_endpoint.py`: the endpoint test now expects `extractorVersion == 2`
  - `services/parser-py/README.md`: the API section lists the three fields
  - `packages/core/src/parser-types.generated.ts`: regenerated
  - `packages/core/src/code-structure.ts`: the Zod literal schema
  - `packages/core/src/code-structure.test.ts`
- Test: `services/parser-py/tests/test_code_literal_context.py`

**Interfaces:**

- Consumes: Task 4 (literals), Task 5 (the snapshot), Task 7 (`CodeStructureResponseSchema` and its drift guard).
- Produces:
  - On the wire and in `@rag/core`'s generated `CodeLiteral`: `callee: string | null`, `argIndex: number | null`, `key: string | null`.
  - In the Zod schema for a literal: `callee: z.string().max(256).nullable().default(null)`, `argIndex: z.number().int().min(0).nullable().default(null)`, `key: z.string().max(128).nullable().default(null)`. The drift guard still holds, because the parsed output type has all three as `T | null`.
  - `CODE_STRUCTURE_SCHEMA_VERSION` stays 1.
  - For Plan 7: `extractorVersion` 2. Its `CODE_EXTRACTOR_VERSION` and `LiteralTuple` follow (its U1 revision).

**Capture convention.** Each context pattern captures the literal as `@context.literal`. A call pattern also captures `@context.callee` on the callee node; Java's `method_invocation` has no single callee node, so it captures the whole call as `@context.call`. A key pattern captures `@context.key`. The literal node types must be the ones Task 4 captures as `@literal`. These patterns were checked against the pinned grammars:

`javascript.scm` (shared by JS, TS and TSX):

```scheme
(call_expression function: (_) @context.callee arguments: (arguments [(string) (template_string)] @context.literal))
(new_expression constructor: (_) @context.callee arguments: (arguments [(string) (template_string)] @context.literal))
(pair key: [(property_identifier) (string)] @context.key value: [(string) (template_string)] @context.literal)
(variable_declarator name: (identifier) @context.key value: [(string) (template_string)] @context.literal)
(assignment_expression left: [(identifier) (member_expression)] @context.key right: [(string) (template_string)] @context.literal)
```

`javascript_only.scm` (the TypeScript grammars have no `field_definition`, so this can't go in the shared file):

```scheme
(field_definition property: (property_identifier) @context.key value: [(string) (template_string)] @context.literal)
```

`typescript.scm`:

```scheme
(public_field_definition name: (property_identifier) @context.key value: [(string) (template_string)] @context.literal)
```

`python.scm`:

```scheme
(call function: (_) @context.callee arguments: (argument_list (string) @context.literal))
(keyword_argument name: (identifier) @context.key value: (string) @context.literal)
(pair key: (string) @context.key value: (string) @context.literal)
(assignment left: [(identifier) (attribute)] @context.key right: (string) @context.literal)
```

`java.scm`:

```scheme
(method_invocation arguments: (argument_list (string_literal) @context.literal)) @context.call
(object_creation_expression type: (_) @context.callee arguments: (argument_list (string_literal) @context.literal))
(variable_declarator name: (identifier) @context.key value: (string_literal) @context.literal)
(assignment_expression left: [(identifier) (field_access)] @context.key right: (string_literal) @context.literal)
(element_value_pair key: (identifier) @context.key value: (string_literal) @context.literal)
```

`csharp.scm` (the anchor `.` keeps a named argument out of the positional patterns, because its first child is the name):

```scheme
(invocation_expression function: (_) @context.callee arguments: (argument_list (argument . [(string_literal) (verbatim_string_literal) (raw_string_literal)] @context.literal)))
(object_creation_expression type: (_) @context.callee arguments: (argument_list (argument . [(string_literal) (verbatim_string_literal) (raw_string_literal)] @context.literal)))
(argument name: (identifier) @context.key [(string_literal) (verbatim_string_literal) (raw_string_literal)] @context.literal)
(attribute_argument name: (identifier) @context.key [(string_literal) (verbatim_string_literal) (raw_string_literal)] @context.literal)
(variable_declarator name: (identifier) @context.key [(string_literal) (verbatim_string_literal) (raw_string_literal)] @context.literal)
(property_declaration name: (identifier) @context.key value: [(string_literal) (verbatim_string_literal) (raw_string_literal)] @context.literal)
(assignment_expression left: [(identifier) (member_access_expression)] @context.key right: [(string_literal) (verbatim_string_literal) (raw_string_literal)] @context.literal)
```

`go.scm` (the anchors keep multi-name declarations such as `a, b := "x", "y"` out):

```scheme
(call_expression function: (_) @context.callee arguments: (argument_list [(interpreted_string_literal) (raw_string_literal)] @context.literal))
(keyed_element key: (literal_element [(identifier) (interpreted_string_literal) (raw_string_literal)] @context.key) value: (literal_element [(interpreted_string_literal) (raw_string_literal)] @context.literal))
(var_spec name: (identifier) @context.key value: (expression_list . [(interpreted_string_literal) (raw_string_literal)] @context.literal .))
(const_spec name: (identifier) @context.key value: (expression_list . [(interpreted_string_literal) (raw_string_literal)] @context.literal .))
(short_var_declaration left: (expression_list . (identifier) @context.key .) right: (expression_list . [(interpreted_string_literal) (raw_string_literal)] @context.literal .))
(assignment_statement left: (expression_list . [(identifier) (selector_expression)] @context.key .) right: (expression_list . [(interpreted_string_literal) (raw_string_literal)] @context.literal .))
```

**The context pass** (in `extract.py`, inside the existing match loop):

- Build a map from the `@context.literal` node's `start_byte` to its context. Task 4's literal loop looks each kept literal up in it; a literal with no entry gets three nulls.
- **`callee`**: the `@context.callee` node's text. For `@context.call` (Java), the source from the call's start to the end of its `name` field. Remove all whitespace (`re.sub(r"\s+", "", …)`); over 256 characters → null.
- **`arg_index`**: set exactly when the callee is. The literal's holder is its parent when that parent is a C# `argument`, else the literal itself. The index is the holder's position among the argument list's named children, skipping `comment` nodes.
- **`key`**: the `@context.key` node's text with whitespace removed. When the key node is one of the language's literal node types, use its value as Task 4 extracts it (the text between the delimiters). Over 128 characters → null.
- If two patterns match the same literal, the first match sets each field and later ones fill only what is still null.

- [ ] **Step 1: Write the failing tests**

`tests/test_code_literal_context.py` (helper `ctx(s) = [(l.value, l.callee, l.arg_index, l.key) for l in s.literals]`):

```python
import pytest
from app.code.extract import extract_code_structure

CALLS = {
    "typescript": ('client.send("orders");\nnew QueueClient(conn, "orders");\n',
                   [("orders", "client.send", 0, None), ("orders", "QueueClient", 1, None)]),
    "javascript": ('client.send("orders");\nnew QueueClient(conn, "orders");\n',
                   [("orders", "client.send", 0, None), ("orders", "QueueClient", 1, None)]),
    "python": ('client.send("orders")\nQueueClient(conn, "orders")\n',
               [("orders", "client.send", 0, None), ("orders", "QueueClient", 1, None)]),
    "java": ('class A { void f() {\n  client.send("orders");\n  new QueueClient(conn, "orders");\n} }\n',
             [("orders", "client.send", 0, None), ("orders", "QueueClient", 1, None)]),
    "csharp": ('class A { void F() {\n  client.Send("orders");\n  new QueueClient(conn, /* c */ "orders");\n} }\n',
               [("orders", "client.Send", 0, None), ("orders", "QueueClient", 1, None)]),
    "go": ('package p\nfunc f() {\n\tch.Publish("orders")\n\tch.QueueDeclare(ctx, "orders")\n}\n',
           [("orders", "ch.Publish", 0, None), ("orders", "ch.QueueDeclare", 1, None)]),
}

KEYS = {
    "typescript": ('const o = { queueName: "orders" };\nlet topic = "orders";\nthis.queue = "orders";\n'
                   'class A { private readonly queueName: string = "orders"; }\n',
                   [("orders", None, None, "queueName"), ("orders", None, None, "topic"),
                    ("orders", None, None, "this.queue"), ("orders", None, None, "queueName")]),
    "javascript": ('const o = { queueName: "orders" };\nclass A { queueName = "orders"; }\n',
                   [("orders", None, None, "queueName"), ("orders", None, None, "queueName")]),
    "python": ('sb.get_queue_sender(queue_name="orders")\nd = {"queueName": "orders"}\nself.topic = "orders"\n',
               [("orders", None, None, "queue_name"), ("queueName", None, None, None),
                ("orders", None, None, "queueName"), ("orders", None, None, "self.topic")]),
    "java": ('class A {\n  String queueName = "orders";\n  void f() { topic = "orders"; }\n}\n'
             '@RabbitListener(queues = "orders") class B {}\n',
             [("orders", None, None, "queueName"), ("orders", None, None, "topic"), ("orders", None, None, "queues")]),
    "csharp": ('class A {\n  const string QueueName = "orders";\n'
               '  void F() { Send(queueName: "orders"); var o = new Opts { Topic = "orders" }; }\n}\n',
               [("orders", None, None, "QueueName"), ("orders", None, None, "queueName"), ("orders", None, None, "Topic")]),
    "go": ('package p\nconst queueName = "orders"\nvar w = kafka.Writer{Topic: "orders"}\n',
           [("orders", None, None, "queueName"), ("orders", None, None, "Topic")]),
}

BARE = {
    "typescript": 'function f() { return "orders"; }\n',
    "javascript": 'function f() { return ["orders"]; }\n',
    "python": 'def f():\n    return "orders"\n',
    "java": 'class A { String f() { return "orders"; } }\n',
    "csharp": 'class A { string F() { return "orders"; } }\n',
    "go": 'package p\nfunc f() string { return "orders" }\n',
}

def ctx(s): return [(l.value, l.callee, l.arg_index, l.key) for l in s.literals]

@pytest.mark.parametrize("language", sorted(CALLS))
def test_literal_context_records_the_callee_and_argument_index(language):
    src, expected = CALLS[language]
    assert ctx(extract_code_structure(src, language)) == expected

@pytest.mark.parametrize("language", sorted(KEYS))
def test_literal_context_records_the_bound_key(language):
    src, expected = KEYS[language]
    assert ctx(extract_code_structure(src, language)) == expected

@pytest.mark.parametrize("language", sorted(BARE))
def test_a_bare_literal_has_no_context(language):
    assert ctx(extract_code_structure(BARE[language], language)) == [("orders", None, None, None)]

def test_a_nested_call_argument_takes_only_its_own_call():
    s = extract_code_structure('outer(inner("orders"));\nsend(["orders"]);\n', "typescript")
    assert ctx(s) == [("orders", "inner", 0, None), ("orders", None, None, None)]

def test_the_callee_loses_whitespace_and_an_overlong_callee_is_null():
    s = extract_code_structure('client\n  .send("orders");\n' + "a" * 257 + '("orders");\n', "typescript")
    assert ctx(s) == [("orders", "client.send", 0, None), ("orders", None, None, None)]

def test_a_python_keyword_argument_sets_key_and_no_callee():
    s = extract_code_structure('ServiceBusClient.get_queue_sender(queue_name="orders")\n', "python")
    assert ctx(s) == [("orders", None, None, "queue_name")]
```

In `test_code_structure_endpoint.py`, the existing response test now expects `cs["extractorVersion"] == 2`.

`code-structure.test.ts`, add:

- `a literal without call-context fields parses with all three null` (an extractor-1 response)
- `keeps callee, argIndex and key on a literal`
- `rejects a negative argIndex and a callee over 256 characters`

- [ ] **Step 2: Run them to verify they fail**

Run: `python -m pytest tests/test_code_literal_context.py tests/test_code_structure_endpoint.py -v` (from `services/parser-py`)
Expected: FAIL (`CodeLiteral` has no attribute `callee`; `extractorVersion` is 1)

Run: `pnpm --filter @rag/core test -- code-structure`
Expected: FAIL (the new cases)

- [ ] **Step 3: Implement the patterns, the context pass and the model fields; bump `EXTRACTOR_VERSION`; re-export and regenerate**

Run `python -m scripts.export_openapi` (from `services/parser-py`), then `pnpm gen:parser-types`, then update the Zod schema.

- [ ] **Step 4: Run them to verify they pass**

Run: `python -m pytest tests/ -v` (from `services/parser-py`), then `pnpm --filter @rag/core build && pnpm --filter @rag/core test && pnpm --filter @rag/rag test -- parser-client && pnpm typecheck`
Expected: PASS, including `test_the_committed_openapi_document_is_current` and the `GRAMMAR_VERSIONS` guard (no pin changed)

- [ ] **Step 5: Commit**

```bash
git add services/parser-py/app/code/queries services/parser-py/app/code/extract.py services/parser-py/app/code/languages.py services/parser-py/app/models.py services/parser-py/openapi.json services/parser-py/tests/test_code_literal_context.py services/parser-py/tests/test_code_structure_endpoint.py services/parser-py/README.md packages/core/src/parser-types.generated.ts packages/core/src/code-structure.ts packages/core/src/code-structure.test.ts
git commit -m "feat(parser): call context on code literals for queue matching"
```

---

## Done when

- `services/parser-py`: `python -m pytest tests/ -v` passes. The image builds with no compiler, and Task 6 Step 5's checks against the running container pass.
- `~/dev/generic-rag-code-structure` on `feat/code-structure`: `pnpm -r build && pnpm -r --filter '!@rag/*e2e' run test`, `pnpm typecheck`, `pnpm lint` and `pnpm format:check` pass.
- `services/parser-py/openapi.json` is current (the snapshot test), and `packages/core/src/parser-types.generated.ts` is regenerated from it.
- `/code-structure` reports `extractorVersion: 2`, and every literal carries `callee`, `argIndex` and `key` (Task 11, for Plan 8's U1). `schemaVersion` is still 1.
- `pnpm eval` runs on this branch and on `origin/main`, and both runs' numbers are in the handoff note. A drop on non-code documents is a bug to fix before shipping.
- Nothing calls `codeStructure()` yet (Plan 7 will). The only behavior changes are:
  - code files keep their exact text and are chunked by definition;
  - a redaction match that spans a newline now keeps the newline.
- No branch is pushed and no PR is opened without the owner's go-ahead.
