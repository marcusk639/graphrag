import { describe, expect, it } from "vitest";
import {
  cfrKey,
  displayName,
  fileKey,
  hostKey,
  isKeyOfKind,
  packageKey,
  personKey,
  queueKey,
  repoKey,
  routeKey,
  serviceKey,
  symbolKey,
  tableKey,
} from "./keys.js";
import { NODE_KINDS } from "./model.js";

describe("node keys", () => {
  it("builds every key with its kind prefix", () => {
    expect(packageKey("npm", "@rag/core")).toBe("package:npm:@rag/core");
    expect(symbolKey("acme/api", "src/a.ts", "Foo.bar")).toBe(
      "symbol:acme/api:src/a.ts#Foo.bar",
    );
    expect(routeKey("API.Example.com", "get", "/v1/sources")).toBe(
      "route:api.example.com:GET /v1/sources",
    );
    expect(cfrKey(38, "4.10")).toBe("cfr:38:4.10");
    expect(personKey("A.Person@Example.COM")).toBe(
      "person:a.person@example.com",
    );
    expect(repoKey("acme/api")).toBe("repo:acme/api");
    expect(fileKey("acme/api", "src/a.ts")).toBe("file:acme/api:src/a.ts");
    expect(serviceKey("billing")).toBe("service:billing");
    expect(hostKey("Billing.Internal")).toBe("host:billing.internal");
    expect(queueKey("orders")).toBe("queue:orders");
    expect(tableKey("public.orders")).toBe("table:public.orders");
  });

  it("checks a key against its kind", () => {
    expect(isKeyOfKind("cfr_section", "cfr:38:4.10")).toBe(true);
    expect(isKeyOfKind("package", "cfr:38:4.10")).toBe(false);
    expect(isKeyOfKind("queue", "queue:")).toBe(false);
    expect(isKeyOfKind("queue", "queue:a\u0000b")).toBe(false);
    expect(isKeyOfKind("queue", "queue:" + "x".repeat(2048))).toBe(false);
  });

  it("accepts a key built by each kind's builder", () => {
    expect(isKeyOfKind("repo", repoKey("a/b"))).toBe(true);
    expect(isKeyOfKind("route", routeKey("h", "post", "/x"))).toBe(true);
    for (const kind of NODE_KINDS) {
      expect(isKeyOfKind(kind, `${kind === "cfr_section" ? "cfr" : kind}:x`)).toBe(true);
    }
  });

  it("derives display names from the key only", () => {
    expect(displayName({ kind: "package", key: "package:npm:react" })).toBe(
      "npm:react",
    );
    expect(displayName({ kind: "cfr_section", key: "cfr:38:4.10" })).toBe(
      "38:4.10",
    );
  });

  it("rejects invalid key parts", () => {
    expect(() => queueKey("")).toThrow(RangeError);
    expect(() => personKey("not-an-email")).toThrow(RangeError);
    expect(() => personKey("a@b@c")).toThrow(RangeError);
    expect(() => repoKey("a\nb")).toThrow(RangeError);
    expect(() => repoKey("x".repeat(2048))).toThrow(RangeError);
    expect(() => cfrKey(0, "4.10")).toThrow(RangeError);
  });

  it("refuses a display name for a key of the wrong kind", () => {
    expect(() => displayName({ kind: "repo", key: "package:npm:react" })).toThrow(
      RangeError,
    );
  });
});
