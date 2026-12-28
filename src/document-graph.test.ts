import { describe, expect, it } from "vitest";
import {
  MAX_EVIDENCE_PER_DOCUMENT,
  validateDocumentGraph,
  type DocumentGraph,
  type EvidenceSpec,
} from "./document-graph.js";
import type { EdgeRef, NodeRef } from "./model.js";

const P: NodeRef = { kind: "package", key: "package:npm:react" };
const R: NodeRef = { kind: "repo", key: "repo:acme/api" };
const dep: EdgeRef = { kind: "depends_on", src: R, dst: P };
const ev = (target: EvidenceSpec["target"]): EvidenceSpec => ({
  target,
  location: { lineStart: 3, lineEnd: 3 },
  builder: "manifest",
  builderVersion: 1,
});
const ok = (g: DocumentGraph) => validateDocumentGraph(g).ok;

describe("validateDocumentGraph", () => {
  it("accepts a graph where every node and edge has evidence", () => {
    expect(
      validateDocumentGraph({
        nodes: [R, P],
        edges: [dep],
        evidence: [ev({ node: R }), ev({ node: P }), ev({ edge: dep })],
      }),
    ).toEqual({ ok: true });
  });

  it("accepts an empty graph", () => {
    expect(validateDocumentGraph({ nodes: [], edges: [], evidence: [] })).toEqual({ ok: true });
  });

  it("rejects an edge whose endpoint is not in the graph", () => {
    expect(ok({ nodes: [R], edges: [dep], evidence: [ev({ node: R }), ev({ edge: dep })] })).toBe(false);
  });

  it("rejects a node or edge with no evidence", () => {
    expect(ok({ nodes: [R, P], edges: [dep], evidence: [ev({ node: R }), ev({ node: P })] })).toBe(false);
    expect(ok({ nodes: [R], edges: [], evidence: [] })).toBe(false);
  });

  it("rejects evidence for something not in the graph, a key of the wrong kind, duplicates, and bad line ranges", () => {
    expect(ok({ nodes: [R], edges: [], evidence: [ev({ node: R }), ev({ node: P })] })).toBe(false);
    expect(
      ok({ nodes: [{ kind: "queue", key: "package:npm:x" }], edges: [], evidence: [ev({ node: { kind: "queue", key: "package:npm:x" } })] }),
    ).toBe(false);
    expect(ok({ nodes: [R, R], edges: [], evidence: [ev({ node: R })] })).toBe(false);
    expect(
      ok({ nodes: [R, P], edges: [dep, dep], evidence: [ev({ node: R }), ev({ node: P }), ev({ edge: dep })] }),
    ).toBe(false);
    const bad = { ...ev({ node: R }), location: { lineStart: 5, lineEnd: 4 } };
    expect(ok({ nodes: [R], edges: [], evidence: [bad] })).toBe(false);
  });

  it("rejects non-integer or out-of-range locations and builder versions", () => {
    const at = (location: EvidenceSpec["location"], builderVersion = 1) => ({
      nodes: [R],
      edges: [],
      evidence: [{ ...ev({ node: R }), location, builderVersion }],
    });
    expect(ok(at({ lineStart: 0 }))).toBe(false);
    expect(ok(at({ lineStart: 1.5 }))).toBe(false);
    expect(ok(at({ lineEnd: 2 }))).toBe(false);
    expect(ok(at({ chunkOrdinal: -1 }))).toBe(false);
    expect(ok(at({ chunkOrdinal: 0 }))).toBe(true);
    expect(ok(at({ lineStart: 1 }, 0))).toBe(false);
    expect(ok(at({ section: "" }))).toBe(false);
  });

  it("rejects unknown kinds, an unknown confidence and an empty builder", () => {
    const n = { kind: "nope", key: "nope:x" } as unknown as NodeRef;
    expect(ok({ nodes: [n], edges: [], evidence: [ev({ node: n })] })).toBe(false);
    const e = { ...dep, kind: "nope" } as unknown as EdgeRef;
    expect(ok({ nodes: [R, P], edges: [e], evidence: [ev({ node: R }), ev({ node: P }), ev({ edge: e })] })).toBe(false);
    expect(ok({ nodes: [R], edges: [], evidence: [{ ...ev({ node: R }), confidence: "sure" as never }] })).toBe(false);
    expect(ok({ nodes: [R], edges: [], evidence: [{ ...ev({ node: R }), builder: "" }] })).toBe(false);
  });

  it("collects every error instead of stopping at the first", () => {
    const r = validateDocumentGraph({ nodes: [R], edges: [dep], evidence: [] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.length).toBeGreaterThanOrEqual(3);
  });

  it("rejects more than MAX_EVIDENCE_PER_DOCUMENT evidence rows", () => {
    const many = Array.from({ length: MAX_EVIDENCE_PER_DOCUMENT + 1 }, () => ev({ node: R }));
    expect(ok({ nodes: [R], edges: [], evidence: many })).toBe(false);
    expect(MAX_EVIDENCE_PER_DOCUMENT).toBe(50_000);
  });
});
