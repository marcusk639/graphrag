import type { DocumentGraph } from "./document-graph.js";
import type {
  Confidence,
  EdgeKind,
  EvidenceLocation,
  NodeKind,
  NodeRef,
} from "./model.js";

/** A piece of evidence the caller may see, with the document it came from. */
export interface Citation {
  documentId: string;
  sourceId: string;
  externalId: string;
  location: EvidenceLocation;
  builder: string;
  confidence?: Confidence;
  detail: Record<string, string | number | boolean>;
}

/**
 * At most this many citations are returned per node or edge (newest first);
 * `evidenceTotal` counts every one the caller may see.
 */
export const MAX_CITATIONS_PER_ITEM = 20;

export interface VisibleNode {
  id: string;
  kind: NodeKind;
  key: string;
  displayName: string;
  evidence: Citation[];
  evidenceTotal: number;
}

export interface VisibleEdge {
  id: string;
  kind: EdgeKind;
  srcNodeId: string;
  dstNodeId: string;
  evidence: Citation[];
  evidenceTotal: number;
}

export const MAX_HOPS = 3;
export const DEFAULT_NEIGHBORHOOD_LIMIT = 100;
export const MAX_NEIGHBORHOOD_LIMIT = 500;

export interface NeighborhoodQuery {
  from: NodeRef;
  edgeKinds?: EdgeKind[];
  direction: "out" | "in" | "both";
  maxHops: 1 | 2 | 3;
  /** Most nodes to return. Defaults to 100, clamped to 500. */
  limit?: number;
  /**
   * The caller's own pick of sources (a tool's `repo` argument, a knowledge
   * base picked in an app). It only narrows what the visibility handle
   * allows; it never widens it.
   */
  sourceIds?: string[];
}

export interface Neighborhood {
  nodes: VisibleNode[];
  edges: VisibleEdge[];
  /** True when more nodes were reachable than the limit allowed. */
  truncated: boolean;
}

/**
 * Storage for the graph, implemented by the host. `TVisibility` is the
 * host's own permission handle; the engine never looks inside it. Reads must
 * return the same result for an item the caller may not see as for one that
 * does not exist.
 */
export interface GraphStore<TVisibility> {
  replaceDocumentGraph(
    documentId: string,
    graph: DocumentGraph,
    build: { contentHash: string; engineVersion: string },
  ): Promise<void>;
  deleteOrphans(): Promise<{ edges: number; nodes: number }>;
  findNode(
    visibility: TVisibility,
    ref: NodeRef,
    sourceIds?: string[],
  ): Promise<VisibleNode | null>;
  neighborhood(
    visibility: TVisibility,
    query: NeighborhoodQuery,
  ): Promise<Neighborhood>;
}
