import { isKeyOfKind } from "./keys.js";
import {
  isConfidence,
  isEdgeKind,
  isNodeKind,
  type Confidence,
  type EdgeRef,
  type EvidenceLocation,
  type NodeRef,
} from "./model.js";

/**
 * One fact a builder found in one document, pointing at the node or edge it
 * supports. `detail` holds per-document data (a symbol's kind, a dependency's
 * version range): it lives here, never on the shared node, so a caller only
 * ever sees the detail of documents they may read.
 */
export interface EvidenceSpec {
  target: { node: NodeRef } | { edge: EdgeRef };
  location: EvidenceLocation;
  builder: string;
  builderVersion: number;
  confidence?: Confidence;
  detail?: Record<string, string | number | boolean>;
}

/** Everything one document contributes to the graph. Replaced as a whole. */
export interface DocumentGraph {
  nodes: NodeRef[];
  edges: EdgeRef[];
  evidence: EvidenceSpec[];
}

/** Bounds one document's write transaction. */
export const MAX_EVIDENCE_PER_DOCUMENT = 50_000;

export type ValidationResult = { ok: true } | { ok: false; errors: string[] };

const nodeId = (n: NodeRef) => `${n.kind}\u0000${n.key}`;
const edgeId = (e: EdgeRef) => `${e.kind}\u0000${nodeId(e.src)}\u0000${nodeId(e.dst)}`;

const isPositiveInt = (v: number) => Number.isInteger(v) && v >= 1;

function locationErrors(where: string, loc: EvidenceLocation): string[] {
  const errors: string[] = [];
  const { lineStart, lineEnd, section, chunkOrdinal } = loc;
  if (lineStart !== undefined && !isPositiveInt(lineStart))
    errors.push(`${where}: lineStart must be an integer >= 1`);
  if (lineEnd !== undefined && !isPositiveInt(lineEnd))
    errors.push(`${where}: lineEnd must be an integer >= 1`);
  if (lineEnd !== undefined && lineStart === undefined)
    errors.push(`${where}: lineEnd needs lineStart`);
  if (lineStart !== undefined && lineEnd !== undefined && lineEnd < lineStart)
    errors.push(`${where}: lineEnd is before lineStart`);
  if (chunkOrdinal !== undefined && !(Number.isInteger(chunkOrdinal) && chunkOrdinal >= 0))
    errors.push(`${where}: chunkOrdinal must be an integer >= 0`);
  if (section !== undefined && section.length === 0)
    errors.push(`${where}: section must not be empty`);
  return errors;
}

/**
 * Checks a document graph before it is stored: kinds and keys are valid,
 * edges join nodes of this graph, nothing is listed twice, every node and
 * edge has evidence, and every piece of evidence points at something in this
 * graph. Returns every error found.
 */
export function validateDocumentGraph(graph: DocumentGraph): ValidationResult {
  const errors: string[] = [];

  if (graph.evidence.length > MAX_EVIDENCE_PER_DOCUMENT)
    errors.push(
      `${graph.evidence.length} evidence rows exceed the limit of ${MAX_EVIDENCE_PER_DOCUMENT}`,
    );

  const nodes = new Set<string>();
  graph.nodes.forEach((n, i) => {
    if (!isNodeKind(n.kind)) errors.push(`node ${i}: unknown kind ${n.kind}`);
    else if (!isKeyOfKind(n.kind, n.key)) errors.push(`node ${i}: key is not a valid ${n.kind} key`);
    const id = nodeId(n);
    if (nodes.has(id)) errors.push(`node ${i}: duplicate ${n.kind} ${n.key}`);
    nodes.add(id);
  });

  const edges = new Set<string>();
  graph.edges.forEach((e, i) => {
    if (!isEdgeKind(e.kind)) errors.push(`edge ${i}: unknown kind ${e.kind}`);
    if (!nodes.has(nodeId(e.src))) errors.push(`edge ${i}: source node is not in the graph`);
    if (!nodes.has(nodeId(e.dst))) errors.push(`edge ${i}: destination node is not in the graph`);
    const id = edgeId(e);
    if (edges.has(id)) errors.push(`edge ${i}: duplicate ${e.kind} edge`);
    edges.add(id);
  });

  const supported = new Set<string>();
  graph.evidence.forEach((ev, i) => {
    const where = `evidence ${i}`;
    if ("node" in ev.target) {
      const id = nodeId(ev.target.node);
      if (!nodes.has(id)) errors.push(`${where}: target node is not in the graph`);
      supported.add(`n\u0000${id}`);
    } else {
      const id = edgeId(ev.target.edge);
      if (!edges.has(id)) errors.push(`${where}: target edge is not in the graph`);
      supported.add(`e\u0000${id}`);
    }
    errors.push(...locationErrors(where, ev.location));
    if (ev.builder.length === 0) errors.push(`${where}: builder must not be empty`);
    if (!isPositiveInt(ev.builderVersion))
      errors.push(`${where}: builderVersion must be an integer >= 1`);
    if (ev.confidence !== undefined && !isConfidence(ev.confidence))
      errors.push(`${where}: unknown confidence ${String(ev.confidence)}`);
  });

  graph.nodes.forEach((n, i) => {
    if (!supported.has(`n\u0000${nodeId(n)}`)) errors.push(`node ${i}: has no evidence`);
  });
  graph.edges.forEach((e, i) => {
    if (!supported.has(`e\u0000${edgeId(e)}`)) errors.push(`edge ${i}: has no evidence`);
  });

  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}
