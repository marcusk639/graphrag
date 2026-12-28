import type { NodeKind, NodeRef } from "./model.js";

/** Longest key a store must accept, prefix included. */
export const MAX_KEY_LENGTH = 2048;

// Control characters (C0, DEL, C1) never appear in a valid key.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

const PREFIX: Record<NodeKind, string> = {
  repo: "repo",
  file: "file",
  symbol: "symbol",
  package: "package",
  service: "service",
  host: "host",
  route: "route",
  queue: "queue",
  table: "table",
  cfr_section: "cfr",
  term: "term",
  person: "person",
  folder: "folder",
  thread: "thread",
  document: "document",
};

function part(name: string, value: string): string {
  if (value.length === 0) throw new RangeError(`${name} must not be empty`);
  if (CONTROL.test(value))
    throw new RangeError(`${name} must not contain control characters`);
  return value;
}

function build(kind: NodeKind, body: string): string {
  const key = `${PREFIX[kind]}:${body}`;
  if (key.length > MAX_KEY_LENGTH)
    throw new RangeError(`${kind} key exceeds ${MAX_KEY_LENGTH} characters`);
  return key;
}

export function repoKey(slug: string): string {
  return build("repo", part("repo slug", slug));
}

export function fileKey(repo: string, path: string): string {
  return build("file", `${part("repo", repo)}:${part("path", path)}`);
}

export function symbolKey(
  repo: string,
  path: string,
  qualifiedName: string,
): string {
  return build(
    "symbol",
    `${part("repo", repo)}:${part("path", path)}#${part("qualified name", qualifiedName)}`,
  );
}

export function packageKey(ecosystem: string, name: string): string {
  return build("package", `${part("ecosystem", ecosystem)}:${part("name", name)}`);
}

export function serviceKey(name: string): string {
  return build("service", part("service name", name));
}

export function hostKey(host: string): string {
  return build("host", part("host", host).toLowerCase());
}

/**
 * A route is keyed by the host that serves it, never by a service name: a
 * service name comes from a deploy manifest the caller may not be allowed to
 * see, while the host appears in the calling code itself.
 */
export function routeKey(host: string, method: string, path: string): string {
  return build(
    "route",
    `${part("host", host).toLowerCase()}:${part("method", method).toUpperCase()} ${part("path", path)}`,
  );
}

export function queueKey(name: string): string {
  return build("queue", part("queue name", name));
}

export function tableKey(name: string): string {
  return build("table", part("table name", name));
}

export function cfrKey(title: number, section: string): string {
  if (!Number.isInteger(title) || title < 1)
    throw new RangeError("CFR title must be a positive integer");
  return build("cfr_section", `${title}:${part("section", section)}`);
}

export function personKey(email: string): string {
  const value = part("email", email);
  const at = value.split("@");
  if (at.length !== 2 || at[0] === "" || at[1] === "")
    throw new RangeError("email must contain exactly one @ between two parts");
  return build("person", value.toLowerCase());
}

export function isKeyOfKind(kind: NodeKind, key: string): boolean {
  const prefix = `${PREFIX[kind]}:`;
  return (
    key.startsWith(prefix) &&
    key.length > prefix.length &&
    key.length <= MAX_KEY_LENGTH &&
    !CONTROL.test(key)
  );
}

/**
 * The name shown for a node: its key without the kind prefix. Derived from
 * the key and nothing else, so a display name can never reveal more than the
 * key a caller was already allowed to see.
 */
export function displayName(ref: NodeRef): string {
  if (!isKeyOfKind(ref.kind, ref.key))
    throw new RangeError(`not a valid ${ref.kind} key`);
  return ref.key.slice(PREFIX[ref.kind].length + 1);
}
