import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginManifest } from "@roubo/shared";
import { filterAdvancedAgainstManifest, stripTopLevelKeyShadows } from "./plugin-config-filter.js";
import { expectConsole, unexpectedConsole } from "../../shared/test/console.js";

function manifest(configSchema: Record<string, unknown> | undefined): PluginManifest {
  return {
    id: "test-plugin",
    name: "Test Plugin",
    version: "0.0.0",
    description: "fixture",
    kind: "integration",
    roubo: "^1.0.0",
    entry: "./index.js",
    permissions: {},
    ...(configSchema ? { configSchema } : {}),
  } as PluginManifest;
}

describe("filterAdvancedAgainstManifest", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps keys the manifest declares (e.g. allowSelfSignedTls)", () => {
    const m = manifest({
      type: "object",
      properties: {
        instance: { type: "string" },
        allowSelfSignedTls: { type: "boolean" },
      },
    });

    const out = filterAdvancedAgainstManifest("ghe", { allowSelfSignedTls: true }, m, "activation");

    expect(out).toEqual({ allowSelfSignedTls: true });
    expect(unexpectedConsole()).toEqual([]);
  });

  it("drops keys that shadow top-level IntegrationConfig fields, even if the manifest lists them (#231 `advanced.sources`)", () => {
    // github-com's manifest declares `sources` in configSchema (because the
    // Configure dialog uses that to drive the per-source UI), but `sources`
    // belongs at the top level of the integration config, never under
    // `advanced`. So an `advanced.sources` leftover must be stripped.
    const m = manifest({
      type: "object",
      properties: {
        sources: { type: "array" },
      },
    });
    const warn = expectConsole("warn", "github-com: dropping stale advanced keys not in manifest");

    const out = filterAdvancedAgainstManifest("github-com", { sources: "" }, m, "activation");

    expect(out).toBeUndefined();
    expect(warn).toHaveLength(1);
    expect(warn[0]).toContain("advanced.sources");
    expect(warn[0]).toContain("source=activation");
  });

  it("drops every advanced key when the manifest has no configSchema", () => {
    const m = manifest(undefined);
    const warn = expectConsole("warn", "advanced.foo");

    const out = filterAdvancedAgainstManifest(
      "no-schema-plugin",
      { foo: 1, bar: 2 },
      m,
      "persist-global",
    );

    expect(out).toBeUndefined();
    expect(warn).toHaveLength(1);
    expect(warn[0]).toContain("advanced.bar");
    expect(warn[0]).toContain("source=persist-global");
  });

  it("drops every advanced key when configSchema is present but has no properties block", () => {
    const m = manifest({ type: "object" });
    const warn = expectConsole("warn", "headless-schema: dropping stale advanced keys");

    const out = filterAdvancedAgainstManifest("headless-schema", { foo: 1 }, m, "persist-project");

    expect(out).toBeUndefined();
    expect(warn).toHaveLength(1);
  });

  it("drops every advanced key when no manifest is available at all", () => {
    const warn = expectConsole("warn", "unknown: dropping stale advanced keys");

    const out = filterAdvancedAgainstManifest("unknown", { foo: 1 }, null, "activation");

    expect(out).toBeUndefined();
    expect(warn).toHaveLength(1);
  });

  it("returns undefined and does not warn for empty/undefined advanced", () => {
    const m = manifest({ type: "object", properties: { allowSelfSignedTls: {} } });

    expect(filterAdvancedAgainstManifest("ghe", undefined, m, "activation")).toBeUndefined();
    expect(filterAdvancedAgainstManifest("ghe", {}, m, "activation")).toBeUndefined();
    expect(unexpectedConsole()).toEqual([]);
  });

  it("emits a single warn per call carrying every dropped key", () => {
    const m = manifest({
      type: "object",
      properties: { allowSelfSignedTls: { type: "boolean" }, sources: { type: "array" } },
    });
    const warn = expectConsole("warn", "ghe: dropping stale advanced keys");

    const out = filterAdvancedAgainstManifest(
      "ghe",
      { allowSelfSignedTls: true, sources: "", legacyToggle: 1 },
      m,
      "activation",
    );

    expect(out).toEqual({ allowSelfSignedTls: true });
    expect(warn).toHaveLength(1);
    expect(warn[0]).toContain("advanced.sources");
    expect(warn[0]).toContain("advanced.legacyToggle");
  });

  it("treats values that are not objects (defence in depth) as nothing to filter", () => {
    const m = manifest({ type: "object", properties: { foo: {} } });

    // The schema enforces `advanced` is an object, but the helper is called
    // with values that have already passed Zod parsing; defend anyway.
    expect(
      filterAdvancedAgainstManifest(
        "x",
        "not-an-object" as unknown as Record<string, unknown>,
        m,
        "activation",
      ),
    ).toBeUndefined();
    expect(unexpectedConsole()).toEqual([]);
  });
});

describe("stripTopLevelKeyShadows", () => {
  it("drops keys that shadow top-level IntegrationConfig fields", () => {
    expect(stripTopLevelKeyShadows({ sources: "", legitToggle: true })).toEqual({
      legitToggle: true,
    });
  });

  it("drops every shadow key it recognises", () => {
    expect(
      stripTopLevelKeyShadows({
        sources: "",
        plugin: "github-com",
        instance: "https://example.com",
        capturedUserId: { externalId: "x" },
        keep: 1,
      }),
    ).toEqual({ keep: 1 });
  });

  it("returns undefined when every key is a shadow (so callers can drop `advanced`)", () => {
    expect(stripTopLevelKeyShadows({ sources: "" })).toBeUndefined();
  });

  it("returns undefined for empty/undefined input", () => {
    expect(stripTopLevelKeyShadows(undefined)).toBeUndefined();
    expect(stripTopLevelKeyShadows({})).toBeUndefined();
  });

  it("leaves a clean advanced block untouched", () => {
    expect(stripTopLevelKeyShadows({ allowSelfSignedTls: true, pageHint: 5 })).toEqual({
      allowSelfSignedTls: true,
      pageHint: 5,
    });
  });

  it("does not mutate its input", () => {
    const input = { sources: "", keep: 1 };
    stripTopLevelKeyShadows(input);
    expect(input).toEqual({ sources: "", keep: 1 });
  });

  it("treats a non-object value (defence in depth) as nothing to filter", () => {
    expect(
      stripTopLevelKeyShadows("not-an-object" as unknown as Record<string, unknown>),
    ).toBeUndefined();
  });
});
