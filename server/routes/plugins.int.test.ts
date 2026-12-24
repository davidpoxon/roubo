// The routes of an installed plugin, over the real plugin manager and plugins
// that run as processes. The keychain is the only stand-in.
// `plugins-install.int.test.ts` has the routes that install and remove one.
import { keychain } from "../test/live-keychain.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PluginRecord } from "@roubo/shared";
import router from "./plugins.js";
import { loadGlobalOverride, saveGlobalOverride } from "../services/integration-overrides.js";
import { ensurePluginActivated } from "../services/plugin-activation.js";
import { getConsent, removeConsent } from "../services/plugin-consent-state.js";
import * as pluginManager from "../services/plugin-manager.js";
import { clearPluginStale, markPluginStale } from "../services/plugin-swap-state.js";
import { getRouboDir } from "../services/state.js";
import { appWith } from "../test/app.js";
import { useLivePlugins, writePlugin } from "../test/live-plugins.js";
import { useLiveProjects } from "../test/live-projects.js";
import { useLiveTracker } from "../test/live-tracker.js";
import { consoleLines } from "../test/output.js";
import { makePermissions } from "../test/plugins.js";

const app = appWith("/", router);
const live = useLiveProjects();

// A plugin that ships with the app. The plugin manager looks for it when it
// starts, so this comes before the plugins of the user.
beforeAll(() => {
  const bundled = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-bundled-"));
  writePlugin(path.join(bundled, "shipped"), "echo", { id: "shipped", kind: "integration" });
  process.env.ROUBO_BUNDLED_PLUGINS_DIR = bundled;
  return () => {
    delete process.env.ROUBO_BUNDLED_PLUGINS_DIR;
    fs.rmSync(bundled, { recursive: true, force: true });
  };
});

const permissions = makePermissions({
  network: { hosts: ["api.github.com"] },
  credentials: { slots: [{ slot: "token", scope: "read", description: "Reads issues" }] },
});
const configSchema = {
  type: "object",
  properties: {
    instance: { type: "string" },
    token: { type: "string", format: "password" },
    allowSelfSignedTls: { type: "boolean" },
    sources: { type: "array" },
  },
};
const tracker = useLiveTracker("github-com", { permissions, configSchema });
const plugins = useLivePlugins("echo", [{ id: "old", kind: "integration", roubo: "^99.0.0" }]);

/** A folder whose manifest nobody can read. */
beforeAll(async () => {
  const dir = writePlugin(plugins.dirOf("broken"), "echo", { id: "broken", kind: "component" });
  fs.writeFileSync(path.join(dir, "roubo-plugin.yaml"), "id: 1\n");
  await pluginManager.registerInstalled(dir);
});

const recordOf = (id: string) => pluginManager.getRecord(id) as PluginRecord;

/** Start the tracker again after a test that stopped it. */
async function whileStopped(action: () => Promise<void>): Promise<void> {
  await tracker.stop("disabled");
  try {
    await action();
  } finally {
    await tracker.start();
  }
}

describe("a request for a plugin that is not there", () => {
  it.each([
    ["post", "/enable"],
    ["post", "/disable"],
    ["post", "/restart"],
    ["post", "/reinstall-shared"],
    ["delete", ""],
    ["get", "/logs"],
    ["get", "/consent"],
    ["post", "/consent"],
    ["get", "/integration"],
    ["post", "/integration/test"],
    ["put", "/integration/config"],
    ["get", "/connection-status"],
  ] as const)(
    "%s /:id%s answers 404, and 400 for an id that no plugin can have",
    async (method, rest) => {
      const missing = await request(app)[method](`/ghost${rest}`).expect(404);
      expect(missing.body).toEqual({ error: "Unknown plugin: ghost" });
      const wrong = await request(app)[method](`/Not_Kebab${rest}`).expect(400);
      expect(wrong.body).toEqual({ error: "Invalid plugin id" });
    },
  );
});

describe("GET /", () => {
  it("lists each plugin with its state, and the version of the host", async () => {
    const { body } = await request(app).get("/").expect(200);
    expect(body.hostApiVersion).toBe(pluginManager.HOST_API_VERSION);
    const byId = (a: PluginRecord, b: PluginRecord) => a.id.localeCompare(b.id);
    expect(body.plugins.sort(byId)).toMatchObject([
      { id: "broken", source: "user", status: "invalid", manifest: null },
      { id: "github-com", source: "user", status: "enabled", pid: expect.any(Number) },
      { id: "old", source: "user", status: "incompatible" },
      { id: "shipped", source: "bundled", status: "enabled" },
    ]);
  });

  // HR-FR-009
  it("marks a plugin that lost its benches in an update", async () => {
    markPluginStale("github-com", [{ projectId: "p1", benchId: 1 }]);
    try {
      const { body } = await request(app).get("/").expect(200);
      const stale = body.plugins.filter((plugin: PluginRecord) => plugin.stale);
      expect(stale.map((plugin: PluginRecord) => plugin.id)).toEqual(["github-com"]);
    } finally {
      clearPluginStale("github-com");
    }
  });
});

describe("the process of a plugin", () => {
  const post = (id: string, action: string) => request(app).post(`/${id}/${action}`);

  it("stops when the user disables the plugin, and starts when they enable it", async () => {
    await post("github-com", "disable").expect(204);
    expect(recordOf("github-com")).toMatchObject({ status: "disabled", pid: null });
    await post("github-com", "enable").expect(204);
    expect(recordOf("github-com")).toMatchObject({ status: "enabled", pid: expect.any(Number) });
  });

  it("is a new one after a restart", async () => {
    const { pid } = recordOf("github-com");
    await post("github-com", "restart").expect(204);
    expect(recordOf("github-com").status).toBe("enabled");
    expect(recordOf("github-com").pid).not.toBe(pid);
  });

  it.each([
    ["old", "enable", /incompatible with this host/],
    ["broken", "enable", /no valid manifest/],
    ["broken", "restart", /no valid manifest/],
  ])("does not start for %s on %s", async (id, action, error) => {
    const { body } = await post(id, action).expect(409);
    expect(body).toEqual({ error: expect.stringMatching(error) });
  });
});

describe("GET /:id/logs", () => {
  const write = (file: string, count: number) => {
    const dir = path.join(plugins.dirOf("old"), "logs");
    fs.mkdirSync(dir, { recursive: true });
    const lines = Array.from(
      { length: count },
      (_, i) => `2026-07-01T00:00:00.000Z host [warn] ${file} ${i + 1}\n`,
    );
    fs.writeFileSync(path.join(dir, `${file}.log`), lines.join(""));
  };
  const logs = (query = "") => request(app).get(`/old/logs${query}`);

  beforeEach(() => {
    write("current", 600);
    write("previous", 2);
  });

  it("gives the last 500 lines, or as many as the request asks for", async () => {
    const { body } = await logs().expect(200);
    expect(body.lines).toHaveLength(500);
    expect(body.lines.at(-1)).toEqual({
      ts: "2026-07-01T00:00:00.000Z",
      source: "host",
      level: "warn",
      text: "current 600",
    });
    const few = await logs("?lines=2").expect(200);
    expect(few.body.lines).toMatchObject([{ text: "current 599" }, { text: "current 600" }]);
  });

  it("gives the lines of the run before", async () => {
    const { body } = await logs("?file=previous").expect(200);
    expect(body.lines).toMatchObject([{ text: "previous 1" }, { text: "previous 2" }]);
  });

  it.each([
    ["?file=bogus", "file must be 'current' or 'previous'"],
    ["?lines=0", "lines must be a positive integer up to 5000"],
    ["?lines=5001", "lines must be a positive integer up to 5000"],
    ["?lines=1.5", "lines must be a positive integer up to 5000"],
  ])("answers 400 to %s", async (query, error) => {
    const { body } = await logs(query).expect(400);
    expect(body).toEqual({ error });
  });

  it("answers 500 when the log cannot be read", async () => {
    const file = path.join(plugins.dirOf("old"), "logs", "current.log");
    fs.rmSync(file);
    fs.mkdirSync(file);
    try {
      const { body } = await logs().expect(500);
      expect(body.error).toContain("EISDIR");
    } finally {
      fs.rmdirSync(file);
    }
  });
});

// CP-FR-011 and CP-FR-012 (#656)
describe("/:id/consent", () => {
  const consent = (id = "github-com") => request(app).get(`/${id}/consent`);
  const accept = (body: object, id = "github-com") =>
    request(app).post(`/${id}/consent`).send(body);

  it("names what a plugin declares, and whether it ships with the app", async () => {
    removeConsent("github-com");
    const { body } = await consent().expect(200);
    expect(body).toEqual({ declared: permissions, firstParty: false });
    const shipped = await consent("shipped").expect(200);
    expect(shipped.body).toMatchObject({ declared: makePermissions(), firstParty: true });
  });

  it("saves what the user accepts, and gives the time of it", async () => {
    removeConsent("github-com");
    const acknowledgedCategories = ["network", "credentials"];
    const { body } = await accept({ acknowledgedCategories }).expect(200);
    expect(body).toMatchObject({ pluginId: "github-com", acknowledgedCategories });
    expect(getConsent("github-com")).toEqual(body);
    expect((await consent().expect(200)).body.consentedAt).toBe(body.consentedAt);
  });

  it("takes no consent that leaves out a permission", async () => {
    removeConsent("github-com");
    const { body } = await accept({ acknowledgedCategories: ["network"] }).expect(400);
    expect(body).toEqual({
      error: "All declared permission categories must be acknowledged",
      declared: ["network", "credentials"],
    });
    expect(getConsent("github-com")).toBeNull();
  });

  it("answers 400 to a body that names no categories", async () => {
    const { body } = await accept({ wrong: true }).expect(400);
    expect(body.error).toMatch(/^Invalid body/);
  });

  it("answers 409 for a plugin whose manifest nobody can read", async () => {
    const error = "Plugin broken has no valid manifest";
    expect((await consent("broken").expect(409)).body).toEqual({ error });
    const res = await accept({ acknowledgedCategories: [] }, "broken").expect(409);
    expect(res.body).toEqual({ error });
  });

  // HR-TC-014 (`plugin-dir-watch.int.test.ts` has its test)
  it("starts a plugin that waited for the consent", async () => {
    const dir = writePlugin(plugins.dirOf("found"), "echo", { id: "found", kind: "component" });
    await pluginManager.registerInstalled(dir, { inertUntilConsent: true });
    try {
      expect(recordOf("found").pid).toBeNull();
      await accept({ acknowledgedCategories: [] }, "found").expect(200);
      expect(recordOf("found")).toMatchObject({ status: "enabled", pid: expect.any(Number) });
    } finally {
      await pluginManager.uninstall("found");
    }
  });
});

describe("the settings of a plugin for all projects", () => {
  const save = (body: object) => request(app).put("/github-com/integration/config").send(body);
  const saved = () => loadGlobalOverride("github-com")?.integration;

  beforeEach(() => {
    fs.rmSync(path.join(getRouboDir(), "integrations"), { recursive: true, force: true });
  });

  it("are only its id before the user saves some", async () => {
    const { body } = await request(app).get("/github-com/integration").expect(200);
    expect(body).toEqual({
      effective: { plugin: "github-com" },
      plugin: {
        id: "github-com",
        installed: true,
        status: "enabled",
        manifest: { name: "github-com", configSchema, permissions },
      },
    });
  });

  it("are saved with the id of the plugin, and answered", async () => {
    const settings = {
      instance: "https://ghe.example",
      advanced: { allowSelfSignedTls: true },
      capturedUserId: { displayName: "alice", externalId: "1" },
    };
    const effective = { plugin: "github-com", ...settings };

    const res = await save(settings).expect(200);

    expect(res.body.effective).toEqual(effective);
    expect(saved()).toEqual(effective);
    const { body } = await request(app).get("/github-com/integration").expect(200);
    expect(body.effective).toEqual(effective);
  });

  it("keep what the request does not name", async () => {
    await save({ instance: "https://ghe.example", advanced: { allowSelfSignedTls: true } });
    await save({ capturedUserId: { displayName: "alice", externalId: "1" } }).expect(200);
    expect(saved()).toMatchObject({
      instance: "https://ghe.example",
      advanced: { allowSelfSignedTls: true },
    });
  });

  // #231: an earlier version left keys that the plugin does not have.
  it("lose each key that the manifest does not have", async () => {
    const lines = consoleLines();
    await save({ advanced: { allowSelfSignedTls: true, legacyToggle: "x" } }).expect(200);
    expect(saved()?.advanced).toEqual({ allowSelfSignedTls: true });
    expect(lines).toEqual([expect.stringMatching(/advanced\.legacyToggle.*source=persist-global/)]);

    await save({ advanced: { sources: "" } }).expect(200);
    expect(saved()).toEqual({ plugin: "github-com" });
  });

  it.each([
    [{ instance: "x", sources: { repos: ["a/b"] } }, /'sources' may not be set on global/],
    [{ bogus: 1 }, /^Invalid body$/],
    [{ instance: 5 }, /^Invalid body$/],
  ])("refuse %j", async (body, error) => {
    const res = await save(body).expect(400);
    expect(res.body.error).toMatch(error);
    expect(saved()).toBeUndefined();
  });

  it("go to the plugin again after each save", async () => {
    live.addProject("p1", { integration: { plugin: "github-com" } });
    tracker.answer("setActiveConfig", { ok: true });
    await save({ instance: "https://ghe.example" }).expect(200);
    await ensurePluginActivated("p1", "github-com");
    await ensurePluginActivated("p1", "github-com");
    const sent = { config: { instance: "https://ghe.example" } };
    expect(tracker.callsOf("setActiveConfig")).toEqual([sent]);

    await save({ capturedUserId: { displayName: "alice", externalId: "1" } }).expect(200);
    await ensurePluginActivated("p1", "github-com");

    expect(tracker.callsOf("setActiveConfig")).toEqual([sent, sent]);
  });

  it("can be saved over a file that nobody can read", async () => {
    await save({ instance: "https://one.example" }).expect(200);
    const dir = path.join(getRouboDir(), "integrations", "_global");
    fs.writeFileSync(path.join(dir, "github-com.yaml"), "integration: [");
    await save({ instance: "https://two.example" }).expect(200);
    expect(saved()).toEqual({ plugin: "github-com", instance: "https://two.example" });
  });
});

describe("POST /:id/integration/test", () => {
  const test = (body: object) => request(app).post("/github-com/integration/test").send(body);

  it("saves the token first, so that the plugin can use it, and names the user", async () => {
    tracker.acceptToken("token", "tok-new");
    tracker.answer("getCurrentUser", { externalId: "1", displayName: "alice" });
    const { body } = await test({ config: { token: "tok-new" } }).expect(200);
    expect(body).toMatchObject({ ok: true, identity: { externalId: "1", displayName: "alice" } });
    expect(keychain.secret("github-com", "token")).toBe("tok-new");
  });

  it("gives the reason of the plugin when it refuses the token", async () => {
    tracker.acceptToken("token", "tok-new");
    const { body } = await test({ config: { token: "tok-old" } }).expect(200);
    expect(body).toEqual({
      ok: false,
      error: { kind: "auth", message: "token: 401 Unauthorized" },
    });
  });

  it("answers 400 to a body with no config", async () => {
    const { body } = await test({ wrong: "field" }).expect(400);
    expect(body).toEqual({ error: "Invalid body: { config: object } required" });
  });

  it("answers 500 when the keychain does not take the token", async () => {
    keychain.refuse("the keychain is locked");
    const { body } = await test({ config: { token: "tok" } }).expect(500);
    expect(body).toEqual({
      error: "credential-store-failed",
      message: "the keychain is locked",
    });
    expect(tracker.calls()).toEqual([]);
  });

  it("answers 503 for a plugin that does not run", async () => {
    await whileStopped(async () => {
      const { body } = await test({ config: {} }).expect(503);
      expect(body).toEqual({
        error: "plugin-not-enabled",
        pluginId: "github-com",
        status: "disabled",
      });
    });
  });
});

describe("GET /:id/connection-status", () => {
  const status = async () =>
    (await request(app).get("/github-com/connection-status").expect(200)).body;
  const connected = { state: "connected", checkedAt: "2026-05-26T09:00:00.000Z" };

  beforeEach(() => pluginManager.invalidateConnectionStatus("github-com"));

  it("asks the plugin each time, with the settings of the user", async () => {
    saveGlobalOverride("github-com", {
      schemaVersion: 1,
      integration: { plugin: "github-com", instance: "https://ghe.example" },
    });
    tracker.answer("setActiveConfig", null);
    tracker.answer("getConnectionStatus", connected);
    const lines = consoleLines();
    expect([await status(), await status()]).toEqual([connected, connected]);
    expect(tracker.callsOf("getConnectionStatus")).toHaveLength(2);
    expect(tracker.callsOf("setActiveConfig")[0]).toEqual({
      config: { plugin: "github-com", instance: "https://ghe.example" },
    });
    expect(lines).toEqual([expect.stringContaining('"trigger":"ui-recheck"')]);
  });

  it("gives the reason of a plugin that fails", async () => {
    tracker.refuse("getConnectionStatus", "no route to host");
    consoleLines();
    expect(await status()).toEqual({
      state: "errored",
      detail: expect.stringContaining("no route to host"),
      checkedAt: expect.any(String),
    });
  });

  it("is disabled for a plugin that does not run", async () => {
    await whileStopped(async () => {
      expect(await status()).toEqual({ state: "disabled" });
    });
  });
});
