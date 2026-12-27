/**
 * HR-TC-036: one applied change of each surface shows one notice, and its text is
 * the recorded sample. The server is the real one and the text is what the client
 * makes of the event. The plugin changes by an update from the marketplace, and
 * each other surface by a save on disk from outside the app.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import "../test/live-keychain.js";
import { putOnline } from "../test/fake-network.js";
import { publish } from "../test/live-catalogs.js";
import type { PersistedState } from "@roubo/shared";
import { inputNoticeText } from "../../client/src/lib/input-changed";
import * as marketplace from "./marketplace.js";
import { makePersistedBench } from "../test/fixtures.js";
import { inputEventsOf } from "../test/input-events.js";
import { manifestYaml, runProgram, writePlugin, type LiveManifest } from "../test/live-plugins.js";
import {
  configFile,
  projectFolder,
  saveJson,
  useLiveServer,
  writeProject,
} from "../test/live-server.js";
import { buildArtifact, releaseEntry } from "../test/marketplace-install.js";
import { useStreamedFrames } from "../test/sse-frames.js";
import { makeWaitFor } from "../test/waits.js";

const consentOf = (pluginId: string) => ({
  pluginId,
  acknowledgedCategories: [],
  consentedAt: "2026-12-01T00:00:00.000Z",
});
const component = (id: string, version = "1.0.0"): LiveManifest => ({
  id,
  version,
  kind: "component",
});

const server = useLiveServer(({ plugins, stateFile }) => {
  saveJson(stateFile("projects.json"), { projects: [writeProject("lantern")] });
  saveJson(stateFile("state.json"), {
    benches: [makePersistedBench({ id: 3, projectId: "lantern", branch: "bench-3" })],
  });
  // "database" is consented, "deploy" waits for its consent, "tracker" needs none.
  writePlugin(path.join(plugins, "database"), "component-echo", component("database"));
  writePlugin(path.join(plugins, "deploy"), "component-echo", component("deploy"));
  writePlugin(path.join(plugins, "tracker"), "echo", { id: "tracker", kind: "integration" });
  saveJson(stateFile("plugins-consent.json"), {
    schemaVersion: 1,
    plugins: { database: consentOf("database") },
  });
});
const frames = useStreamedFrames();

const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, "utf-8")) as T;

/** Change a JSON state file as an editor does. The app wrote it, or nothing did. */
function edit<T extends object>(name: string, change: (saved: T) => object): void {
  const file = server.stateFile(name);
  saveJson(file, change(fs.existsSync(file) ? readJson<T>(file) : ({} as T)));
}

/** Update "database" from the marketplace, as Settings > Plugins does. */
async function updateDatabase(version: string): Promise<void> {
  const { tgz, digest } = await buildArtifact(
    "database",
    version,
    manifestYaml(component("database", version)),
    { "index.cjs": runProgram("component-echo") },
  );
  const assetUrl = "https://releases.example/database.tgz";
  putOnline(assetUrl, fs.readFileSync(tgz));
  const entry = { id: "database", name: "database", kind: "component", version } as const;
  await publish([releaseEntry(assetUrl, { ...entry, integrity: digest })]);
  const { stagingToken } = await marketplace.update("database");
  const confirmed = await fetch(`${server.origin}/api/plugins/install/${stagingToken}/confirm`, {
    method: "POST",
  });
  expect(confirmed.status).toBe(201);
}

const notices = () => inputEventsOf(frames).map(inputNoticeText);
const waitFor = makeWaitFor(() => `the notices are ${JSON.stringify(notices())}`);

describe("HR-TC-036: the notice of an applied change of each surface", () => {
  it.each<{ surface: string; save: () => void | Promise<void>; sample: string }>([
    {
      surface: "project-config",
      save: () => fs.appendFileSync(configFile("lantern"), "# saved by hand\n"),
      sample: "Project lantern: roubo.yaml applied.",
    },
    {
      surface: "plugin",
      // A copy saved over the folder by hand has no version in its notice.
      save: () => updateDatabase("1.4.0"),
      sample: "Plugin database updated to 1.4.0.",
    },
    {
      surface: "settings",
      save: () =>
        edit<{ jigs?: object }>("settings.json", (saved) => ({
          ...saved,
          jigs: { ...saved.jigs, defaultAgentPluginId: "claude-code" },
        })),
      sample: "Settings applied: default agent.",
    },
    {
      surface: "projects",
      save: () =>
        edit<{ projects: object[] }>("projects.json", (saved) => ({
          ...saved,
          projects: [...saved.projects, writeProject("lantern-2", 42_000)],
        })),
      sample: "Project lantern-2 registered from ~/Developer/lantern-2.",
    },
    {
      surface: "bench-state",
      save: () =>
        edit<PersistedState>("state.json", (saved) => ({
          ...saved,
          benches: saved.benches.map((bench) => ({ ...bench, branch: "renamed-by-hand" })),
        })),
      sample: "Bench state applied: bench 3 on lantern.",
    },
    {
      surface: "auth",
      save: () => saveJson(server.stateFile("auth.json"), { githubToken: "a-token" }),
      sample: "GitHub credentials applied.",
    },
    {
      surface: "consent",
      save: () =>
        edit<{ plugins: object }>("plugins-consent.json", (saved) => ({
          ...saved,
          plugins: { ...saved.plugins, deploy: consentOf("deploy") },
        })),
      sample: "Plugin consent applied: deploy.",
    },
    {
      surface: "plugin-state",
      save: () =>
        edit<{ plugins?: object }>("plugins-state.json", (saved) => ({
          schemaVersion: 1,
          ...saved,
          plugins: { ...saved.plugins, tracker: "disabled" },
        })),
      sample: "Plugin tracker disabled.",
    },
    {
      surface: "env",
      save: () => fs.writeFileSync(server.stateFile(".env"), "HR_ONE=1\nHR_TWO=2\n"),
      sample: "Environment file applied: 2 keys changed.",
    },
  ])("$surface: $sample", async ({ save, sample }) => {
    await save();

    await waitFor(() => notices().length > 0);

    expect(notices()).toEqual([sample]);
  });
});
