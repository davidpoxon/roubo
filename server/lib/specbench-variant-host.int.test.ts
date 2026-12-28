import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeBench } from "../test/fixtures.js";
import { registerSpecbenchVariantHost, specbenchVariantHost } from "./specbench-variant-host.js";
import * as registry from "../services/variant-host-registry.js";

let tmp: string;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roubo-specbench-host-")));
});

afterEach(() => {
  registry.unregisterVariantHost("specbench");
  fs.rmSync(tmp, { recursive: true, force: true });
});

function specBench(overrides: Parameters<typeof makeBench>[0] = {}) {
  const specFolder = path.join(tmp, "repo", ".specifications", "fixture-spec");
  fs.mkdirSync(specFolder, { recursive: true });
  return makeBench({
    variant: "specbench",
    workspacePath: path.join(tmp, "ws", "bench-1"),
    focusedSpecPath: specFolder,
    deliveryBindMode: "launch",
    ...overrides,
  });
}

describe("VariantHostRegistry defaults", () => {
  it("a bench whose variant has no host keeps its workspace, its state and its teardown", async () => {
    const plain = makeBench();
    const testbench = makeBench({
      variant: "testbench",
      focusedSpecPath: "/r/.specifications/s/test-cases.json",
    });
    for (const bench of [plain, testbench]) {
      expect(registry.componentRoot(bench)).toBe(bench.workspacePath);
      expect(await registry.verifyVariantState(bench)).toEqual({ ok: true });
      expect(registry.teardownLabel(bench)).toBeUndefined();
      await expect(registry.beforeTeardown(bench)).resolves.toBeUndefined();
    }
  });

  it("routes a variant's ports to the host that registered for it", () => {
    registerSpecbenchVariantHost();
    expect(registry.getVariantHost("specbench")).toBe(specbenchVariantHost);
    expect(registry.getVariantHost("testbench")).toBeUndefined();
    expect(registry.getVariantHost(undefined)).toBeUndefined();
    expect(registry.teardownLabel(specBench())).toBe("Releasing the delivery session");
  });
});

describe("Spec Bench host: componentRoot", () => {
  it("is the bench workspace", () => {
    const bench = specBench();
    expect(specbenchVariantHost.componentRoot(bench)).toBe(bench.workspacePath);
  });
});

describe("Spec Bench host: verifyVariantState", () => {
  it("is sound while the spec folder is on disk", async () => {
    expect(await specbenchVariantHost.verifyVariantState(specBench())).toEqual({ ok: true });
  });

  it("reports a missing spec folder", async () => {
    const bench = specBench({ focusedSpecPath: path.join(tmp, "repo", ".specifications", "gone") });
    const result = await specbenchVariantHost.verifyVariantState(bench);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toMatch(/Spec folder not found/);
  });
});

describe("Spec Bench host: beforeTeardown", () => {
  it("leaves the checkout's spec folder and its files untouched, and never copies the workspace record there", async () => {
    const bench = specBench();
    const checkout = bench.focusedSpecPath ?? "";
    fs.writeFileSync(path.join(checkout, "test-results.json"), '{"results":[]}\n');
    fs.writeFileSync(path.join(checkout, "delivery-observation.json"), '{"checkout":1}\n');
    const workspaceFolder = path.join(bench.workspacePath, ".specifications", "fixture-spec");
    fs.mkdirSync(workspaceFolder, { recursive: true });
    fs.writeFileSync(path.join(workspaceFolder, "delivery-observation.json"), '{"seq":7}\n');

    await specbenchVariantHost.beforeTeardown(bench);

    expect(fs.readdirSync(checkout).sort()).toEqual([
      "delivery-observation.json",
      "test-results.json",
    ]);
    expect(fs.readFileSync(path.join(checkout, "delivery-observation.json"), "utf8")).toBe(
      '{"checkout":1}\n',
    );
    expect(fs.readFileSync(path.join(checkout, "test-results.json"), "utf8")).toBe(
      '{"results":[]}\n',
    );
  });

  it("SB-TC-023 forgets the operator's last view of the delivery, whose record goes with the workspace", async () => {
    const bench = specBench({
      deliveryLastViewedSeq: 120,
      deliveryLastViewedDeliveryId: "demo-delivery-1",
    });
    await specbenchVariantHost.beforeTeardown(bench);
    expect(bench.deliveryLastViewedSeq).toBeUndefined();
    expect(bench.deliveryLastViewedDeliveryId).toBeUndefined();
  });
});
