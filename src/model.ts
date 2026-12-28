/**
 * The graph model shared by every builder and every store. Nodes are shared
 * across documents (two repos that depend on react share one
 * `package:npm:react` node), so a node carries only its key: everything that
 * comes from one document lives on that document's evidence.
 */

export const NODE_KINDS = [
  "repo",
  "file",
  "symbol",
  "package",
  "service",
  "host",
  "route",
  "queue",
  "table",
  "cfr_section",
  "term",
  "person",
  "folder",
  "thread",
  "document",
] as const;

export type NodeKind = (typeof NODE_KINDS)[number];

export const EDGE_KINDS = [
  "contains",
  "defines",
  "imports",
  "references",
  "calls",
  "depends_on",
  "publishes",
  "exposes",
  "owns",
  "calls_route",
  "publishes_to",
  "consumes",
  "reads",
  "writes",
  "cites",
  "defines_term",
  "uses_term",
  "authored",
  "reply_to",
  "links_to",
] as const;

export type EdgeKind = (typeof EDGE_KINDS)[number];

export const CONFIDENCES = [
  "exact",
  "pattern",
  "resolved",
  "ambiguous",
  "unresolved",
] as const;

/**
 * How sure a builder is of an edge. `exact` and `pattern` grade service-call
 * matches; `resolved`, `ambiguous` and `unresolved` grade symbol references.
 */
export type Confidence = (typeof CONFIDENCES)[number];

export interface NodeRef {
  kind: NodeKind;
  key: string;
}

export interface EdgeRef {
  kind: EdgeKind;
  src: NodeRef;
  dst: NodeRef;
}

/** Where in its document a piece of evidence was found. Lines are 1-based. */
export interface EvidenceLocation {
  lineStart?: number;
  lineEnd?: number;
  section?: string;
  chunkOrdinal?: number;
}

export function isNodeKind(value: string): value is NodeKind {
  return (NODE_KINDS as readonly string[]).includes(value);
}

export function isEdgeKind(value: string): value is EdgeKind {
  return (EDGE_KINDS as readonly string[]).includes(value);
}

export function isConfidence(value: string): value is Confidence {
  return (CONFIDENCES as readonly string[]).includes(value);
}
