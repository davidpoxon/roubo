// The routes that install, update and remove a plugin, over the real installer
// and plugin manager: a plugin that is installed runs as a process. The internet
// is the stand-in. `plugins.int.test.ts` has the routes of an installed plugin.
import { putOnline } from "../test/fake-network.js";
import { addCatalog, publish } from "../test/live-catalogs.js";
import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import type { MarketplaceCatalogEntry, PluginRecord } from "@roubo/shared";
import router from "./plugins.js";
import { isNotBound, resolveBinding } from "../services/component-plugin-registry.js";
import * as marketplace from "../services/marketplace.js";
import { getConsent, removeConsent } from "../services/plugin-consent-state.js";
import * as pluginInstaller from "../services/plugin-installer.js";
import * as pluginManager from "../services/plugin-manager.js";
import * as ledger from "../services/resource-ownership-ledger.js";
import * as state from "../services/state.js";
import { appWith } from "../test/app.js";
import { inputEventsOf } from "../test/input-events.js";
import {
  manifestYaml,
  runProgram,
  useLivePlugins,
  useShippedPlugins,
  writePlugin,
  type LiveManifest,
} from "../test/live-plugins.js";
import { useLiveProjects } from "../test/live-projects.js";
import { buildArtifact, releaseEntry, whileStagingFails } from "../test/marketplace-install.js";
import { makePermissions } from "../../shared/test/plugins.js";
import { useStreamedFrames } from "../test/sse-frames.js";
import { waitFor } from "../test/waits.js";
import { expectConsole } from "../../shared/test/console.js";

const app = appWith("/", router);
const live = useLiveProjects();
const frames = useStreamedFrames();
const notices = () => inputEventsOf(frames).map((event) => event.summary);

// One of them is for the test that replaces it.
useShippedPlugins("echo", [
  { id: "shipped", kind: "component" },
  { id: "copied", kind: "component" },
]);
const plugins = useLivePlugins("echo", []);

afterEach(async () => {
  state.saveState({ benches: [] });
  for (const { id, source, pluginDir } of pluginManager.listInstalled()) {
    if (source === "bundled") continue;
    await pluginManager.unregisterRemoved(id);
    fs.rmSync(pluginDir, { recursive: true, force: true });
    removeConsent(id);
  }
});

const permissions = makePermissions({
  network: { hosts: ["redis.example"] },
  processes: { executables: ["redis-cli"] },
});

/** The folder of a plugin that the user has, which is not installed. */
const folderOf = (id: string, manifest: Partial<LiveManifest> = {}) =>
  writePlugin(path.join(live.dir, id), "echo", { id, kind: "component", permissions, ...manifest });

/** Install version 1.1.0 of this plugin, and wait until it answers. */
async function installed(id: string): Promise<PluginRecord> {
  const manifest: LiveManifest = { id, kind: "component", version: "1.1.0" };
  const record = await pluginManager.registerInstalled(
    writePlugin(plugins.dirOf(id), "echo", manifest),
  );
  await pluginManager.invoke(id, "ping", {});
  return record;
}

/** Install a plugin that runs this code when it is told to stop. */
async function installedWithStop(id: string, code: string): Promise<PluginRecord> {
  const dir = writePlugin(plugins.dirOf(id), "echo", { id, kind: "component", version: "1.1.0" });
  const handler = `process.on("SIGTERM", () => {\n${code}\n});\n`;
  fs.writeFileSync(path.join(dir, "index.cjs"), handler + runProgram("echo"));
  const record = await pluginManager.registerInstalled(dir);
  await pluginManager.invoke(id, "ping", {});
  return record;
}

/** The first line of the plugin comes when it stops. */
const LAST_WORDS = `process.stderr.write("the plugin stops\\n", () => process.exit(0));`;

/** Put version 1.2.0 of `redis` online on this host, and answer its entry. */
async function release(
  host: string,
  manifest: Partial<LiveManifest> = {},
): Promise<MarketplaceCatalogEntry> {
  const next: LiveManifest = {
    id: "redis",
    kind: "component",
    version: "1.2.0",
    permissions,
    ...manifest,
  };
  const { tgz, digest } = await buildArtifact("redis", "1.2.0", manifestYaml(next), {
    "index.cjs": runProgram("echo"),
  });
  const assetUrl = `https://${host}/redis.tgz`;
  putOnline(assetUrl, fs.readFileSync(tgz));
  return releaseEntry(assetUrl, {
    id: "redis",
    name: "redis",
    kind: "component",
    version: "1.2.0",
    integrity: digest,
  });
}

const install = (source: string, value: unknown) =>
  request(app).post("/install").send({ source, value });
const confirm = (token: string) => request(app).post(`/install/${token}/confirm`);
const cancel = (token: string) => request(app).post(`/install/${token}/cancel`);
/** The log line of a plugin folder that was applied with this action. */
const applied = (action: string) =>
  new RegExp(`^\\[input-watcher\\] surface=plugin .*outcome=applied .*action=${action}$`);
const NO_TOKEN = "11111111-1111-4111-8111-111111111111";

describe("POST /install", () => {
  it("reads the plugin of a folder, and installs nothing yet", async () => {
    const folder = folderOf("redis");
    const { body } = await install("local", folder).expect(200);
    expect(body).toEqual({
      stagingToken: expect.stringMatching(/^[0-9a-f-]{36}$/),
      manifest: expect.objectContaining({ id: "redis", permissions }),
      source: { type: "local", path: folder },
    });
    expect(pluginManager.getRecord("redis")).toBeUndefined();
  });

  it.each([
    ["bogus", "x", "source must be 'git' or 'local'"],
    ["git", "   ", "value must be a non-empty string"],
    ["local", undefined, "value must be a non-empty string"],
  ])("answers 400 to the source %s with %j", async (source, value, error) => {
    const { body } = await install(source, value).expect(400);
    expect(body).toEqual({ error, code: "invalid-input" });
  });

  // `community-plugin-install.spec.ts` installs one from a git server.
  it("gives the words of git when it cannot clone", async () => {
    const { body } = await install("git", "git://127.0.0.1:1/redis.git").expect(400);
    expect(body).toEqual({
      error: expect.stringMatching(/^Could not clone repository\. git exited with code 128: \S/),
      code: "clone-failed",
    });
  });

  it.each<[string, number, string, (folder: string) => void]>([
    ["is not there", 400, "invalid-input", (folder) => fs.rmSync(folder, { recursive: true })],
    [
      "has no manifest",
      400,
      "missing-manifest",
      (folder) => fs.rmSync(path.join(folder, "roubo-plugin.yaml")),
    ],
    [
      "has a manifest that nobody can read",
      400,
      "invalid-manifest",
      (folder) => fs.writeFileSync(path.join(folder, "roubo-plugin.yaml"), "id: 1\n"),
    ],
    [
      "is for another Roubo",
      400,
      "incompatible-host",
      () => void folderOf("redis", { roubo: "^99.0.0" }),
    ],
  ])("refuses a folder that %s with %i %s", async (_what, status, code, change) => {
    const folder = folderOf("redis");
    change(folder);
    const { body } = await install("local", folder).expect(status);
    expect(body).toEqual({ error: expect.any(String), code });
  });

  it("refuses a plugin that is installed already", async () => {
    await installed("redis");
    const { body } = await install("local", folderOf("redis")).expect(409);
    expect(body).toEqual({ error: expect.stringContaining('"redis"'), code: "duplicate-id" });
  });

  it("answers 500 when it has no place for the plugin", async () => {
    await whileStagingFails(async () => {
      const { body } = await install("local", folderOf("redis")).expect(500);
      expect(body).toEqual({ error: expect.stringContaining("EEXIST"), code: "internal" });
    });
  });
});

describe("POST /install/:token/confirm", () => {
  // The bench start that the missing plugin stopped can go on (#991). The
  // notice is the only one that the user gets (HR-TC-022).
  it("CPHMTP-TC-077 S003 installs a plugin of a source, with the consent that the user just gave", async () => {
    live.addProject("p1", { components: { cache: { plugin: { id: "redis" }, config: {} } } });
    expect(resolveBinding("p1", "cache")).toEqual({ reason: "not-installed", pluginId: "redis" });
    const sourceId = await addCatalog([await release("acme.example")]);
    const { stagingToken } = await marketplace.install("redis", sourceId);
    const lines = expectConsole("info", applied("register"));

    const { body } = await confirm(stagingToken).expect(201);

    expect(body.plugin).toMatchObject({
      id: "redis",
      source: "user",
      status: "enabled",
      pid: expect.any(Number),
      sourceId,
      unverified: true,
    });
    expect(getConsent("redis")?.acknowledgedCategories).toEqual(["network", "processes"]);
    expect(isNotBound(resolveBinding("p1", "cache"))).toBe(false);
    expect(notices()).toEqual(["Plugin redis installed."]);
    expect(lines).toHaveLength(1);
  });

  it("saves no consent for a plugin that nobody can read", async () => {
    const { body: preview } = await install("local", folderOf("redis")).expect(200);
    const staged = path.join(pluginInstaller.__test.stagingRoot(), preview.stagingToken);
    fs.writeFileSync(path.join(staged, "roubo-plugin.yaml"), "id: 1\n");
    expectConsole("info", applied("register"));
    const { body } = await confirm(preview.stagingToken).expect(201);
    expect(body.plugin).toMatchObject({ id: "redis", status: "invalid", manifest: null });
    expect(getConsent("redis")).toBeNull();
  });

  // HR-TC-012 (`plugin-dir-watch.int.test.ts` has its test)
  it("updates a plugin, and says that its benches kept their components", async () => {
    const { pid } = await installed("redis");
    ledger.recordComposeProject("redis", "p1", 2, "roubo-p1-bench-2");
    await publish([await release("releases.example")]);
    const { stagingToken } = await marketplace.update("redis");
    expectConsole("info", applied("swap"));

    const { body } = await confirm(stagingToken).expect(201);

    expect(body.plugin).toMatchObject({ manifest: { version: "1.2.0" }, status: "enabled" });
    expect(body.plugin.pid).not.toBe(pid);
    expect(notices()).toEqual(["Plugin redis updated to 1.2.0. 1 bench kept its components."]);
  });

  it("updates a plugin that writes to its log for the first time when it stops", async () => {
    const { pluginDir } = await installedWithStop("redis", LAST_WORDS);
    await publish([await release("releases.example")]);
    const { stagingToken } = await marketplace.update("redis");
    expectConsole("info", applied("swap"));

    const { body } = await confirm(stagingToken).expect(201);

    expect(body.plugin).toMatchObject({ manifest: { version: "1.2.0" }, status: "enabled" });
    expect(fs.existsSync(path.join(pluginDir, "logs"))).toBe(false);
  });

  it("keeps the old version running when it cannot move its folder aside", async () => {
    await installed("redis");
    await publish([await release("releases.example")]);
    const { stagingToken } = await marketplace.update("redis");
    const taken = path.join(pluginInstaller.__test.stagingRoot(), `${stagingToken}-prev`);
    fs.mkdirSync(path.join(taken, "in-the-way"), { recursive: true });

    const { body } = await confirm(stagingToken).expect(500);

    fs.rmSync(taken, { recursive: true });
    expect(body).toEqual({
      error: expect.stringMatching(/^Failed to back up existing plugin: /),
      code: "internal",
    });
    expect(pluginManager.getRecord("redis")?.manifest?.version).toBe("1.1.0");
    expect(await pluginManager.invoke("redis", "ping", {})).toBe("pong");
    expect(notices()).toEqual([]);
  });

  it("starts the old version again when the new one cannot take its place", async () => {
    await installedWithStop("redis", LAST_WORDS);
    await publish([await release("releases.example")]);
    const { stagingToken } = await marketplace.update("redis");
    fs.rmSync(path.join(pluginInstaller.__test.stagingRoot(), stagingToken), { recursive: true });

    const { body } = await confirm(stagingToken).expect(500);

    expect(body).toEqual({
      error: expect.stringMatching(/^Failed to install plugin: /),
      code: "internal",
    });
    expect(pluginManager.getRecord("redis")?.manifest?.version).toBe("1.1.0");
    expect(await pluginManager.invoke("redis", "ping", {})).toBe("pong");
    expect(notices()).toEqual([]);
  });

  it("does not update a plugin in a way that breaks a bench that uses it", async () => {
    await installed("redis");
    ledger.recordComposeProject("redis", "p1", 2, "roubo-p1-bench-2");
    await publish([await release("releases.example", { kind: "integration" })]);
    const { stagingToken } = await marketplace.update("redis");

    const { body } = await confirm(stagingToken).expect(409);

    expect(body).toEqual({
      error: expect.stringMatching(/^Plugin "redis" was not updated: .*Stop bench 2, then update/),
      code: "plugin-swap-refused",
    });
    expect(pluginManager.getRecord("redis")?.manifest?.version).toBe("1.1.0");
    expect(getConsent("redis")).toBeNull();
    expect(notices()).toEqual([]);
  });

  it("answers 404 for a token that is not known, and 400 for one that is no token", async () => {
    const unknown = await confirm(NO_TOKEN).expect(404);
    expect(unknown.body.code).toBe("unknown-token");
    const wrong = await confirm("not-a-uuid").expect(400);
    expect(wrong.body).toEqual({ error: "Invalid staging token", code: "invalid-input" });
  });
});

describe("POST /install/:token/cancel", () => {
  it("drops the plugin that waited for the user", async () => {
    const { body } = await install("local", folderOf("redis")).expect(200);
    const staged = path.join(pluginInstaller.__test.stagingRoot(), body.stagingToken);
    expect(fs.existsSync(staged)).toBe(true);
    await cancel(body.stagingToken).expect(204);
    expect(fs.existsSync(staged)).toBe(false);
    await confirm(body.stagingToken).expect(404);
  });

  it("answers 204 for a token that is not known, and 400 for one that is no token", async () => {
    await cancel(NO_TOKEN).expect(204);
    const { body } = await cancel("not-a-uuid").expect(400);
    expect(body).toEqual({ error: "Invalid staging token", code: "invalid-input" });
  });
});

describe("DELETE /:id", () => {
  const remove = (id: string) => request(app).delete(`/${id}`);

  // HR-TC-018 (`plugin-dir-watch.int.test.ts` has its test)
  it("removes the plugin and its folder, with one notice", async () => {
    const { pluginDir } = await installed("redis");
    const lines = expectConsole("info", applied("unregister"));
    const { body } = await remove("redis").expect(200);
    expect(body).toEqual({ id: "redis", removed: true });
    expect(pluginManager.getRecord("redis")).toBeUndefined();
    expect(fs.existsSync(pluginDir)).toBe(false);
    expect(notices()).toEqual(["Plugin redis removed."]);
    expect(lines).toHaveLength(1);
  });

  it("installs a plugin again whose last line came after it was removed", async () => {
    const dir = plugins.dirOf("redis");
    const wrote = path.join(live.dir, "wrote");
    // A process of the plugin that lives on until the folder is gone, and then writes.
    const child = `
      const fs = require("fs");
      const look = setInterval(() => {
        if (fs.existsSync(${JSON.stringify(dir)})) return;
        clearInterval(look);
        process.stderr.write("late\\n", () => fs.writeFileSync(${JSON.stringify(wrote)}, ""));
      }, 10);`;
    await installedWithStop(
      "redis",
      `require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(child)}], {
        detached: true, stdio: ["ignore", "ignore", "inherit"],
      });
      process.exit(0);`,
    );
    expectConsole("info", applied("unregister"));
    await remove("redis").expect(200);
    await waitFor(() => fs.existsSync(wrote));
    await pluginManager.__test.flushLogs();

    const { body } = await install("local", folderOf("redis")).expect(200);
    expectConsole("info", applied("register"));
    await confirm(body.stagingToken).expect(201);
  });

  // HR-TC-017 (`plugin-swap.int.test.ts` has its test)
  it.each([
    [[2], "Plugin redis not removed. Bench 2 uses it. Clear that bench first."],
    [[2, 5], "Plugin redis not removed. Benches 2 and 5 use it. Clear those benches first."],
  ])("names benches %j when they use the plugin", async (benchIds, notice) => {
    await installed("redis");
    for (const id of benchIds) ledger.recordProcess("redis", "p1", id, `p1:${id}:cache`);
    const { body } = await remove("redis").expect(409);
    expect(body).toEqual({
      error: expect.stringContaining("redis"),
      code: "plugin-in-use",
      benchIds,
      notice,
    });
    expect(pluginManager.getRecord("redis")?.status).toBe("enabled");
  });

  it("keeps the plugin that a project gets its issues from", async () => {
    await installed("redis");
    live.addProject("p1", { integration: { plugin: "redis" } });
    const { body } = await remove("redis").expect(409);
    expect(body).toEqual({
      error: expect.stringContaining("is the active integration for project(s): p1"),
    });
  });

  it("keeps a plugin that ships with the app", async () => {
    const { body } = await remove("shipped").expect(409);
    expect(body).toEqual({ error: "Bundled plugins cannot be uninstalled: shipped" });
  });
});

// #758: Docker can isolate a plugin only from a folder that it can share.
describe("POST /:id/reinstall-shared", () => {
  it("copies a plugin that ships with the app to the folder of the user, and starts it there", async () => {
    expectConsole("info", applied("register"));
    const { body } = await request(app).post("/copied/reinstall-shared").expect(200);
    expect(body).toMatchObject({
      id: "copied",
      source: "user",
      status: "enabled",
      pluginDir: plugins.dirOf("copied"),
    });
    expect(notices()).toEqual([
      "Plugin copied installed. Grant consent in Settings > Plugins to enable it.",
    ]);
  });

  it("does not copy a plugin that is there already", async () => {
    await installed("redis");
    const { body } = await request(app).post("/redis/reinstall-shared").expect(409);
    expect(body.error).toMatch(/^Only bundled plugins can be reinstalled/);
  });
});
