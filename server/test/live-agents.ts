// Real agent plugins for a route test.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, beforeEach } from "vitest";
import type {
  AgentLaunchDescriptor,
  NotificationWiring,
} from "@roubo/shared/agent-launch-descriptor-schema";
import { upsertConsent } from "../services/plugin-consent-state.js";
import { useLivePlugins, type LiveManifest } from "./live-plugins.js";

export type AgentManifest = Omit<LiveManifest, "kind">;

const asAgent = (manifest: AgentManifest): LiveManifest => ({ ...manifest, kind: "agent" });

/** Install and start these agents for all the tests of the file. */
export function useLiveAgents(manifests: AgentManifest[]): void {
  useLivePlugins("agent-echo", manifests.map(asAgent));
}

interface LaunchRequest {
  config: Record<string, unknown>;
  context: Record<string, unknown>;
}

interface LaunchFile {
  descriptor: Partial<AgentLaunchDescriptor>;
  requests: LaunchRequest[];
  refusal?: string;
}

export interface ScriptedAgent {
  id: string;
  /** Let each launch have these parts of a descriptor. */
  launchWith(descriptor: Partial<AgentLaunchDescriptor>): void;
  /** Let each launch fail with this message. */
  refuse(message: string): void;
  /** What the server asked for, in order. */
  requests(): LaunchRequest[];
}

/**
 * Install and start an agent whose launch descriptor each test writes. Each
 * test starts with a descriptor of the command `node` with no capability, and
 * with the consent for the plugin.
 */
export function useScriptedAgent(manifest: AgentManifest): ScriptedAgent {
  const plugins = useLivePlugins("agent-scripted", [asAgent(manifest)]);
  const file = () => path.join(plugins.dirOf(manifest.id), "launch.json");
  const read = () => JSON.parse(fs.readFileSync(file(), "utf8")) as LaunchFile;
  const write = (state: LaunchFile) => fs.writeFileSync(file(), JSON.stringify(state));
  const agent: ScriptedAgent = {
    id: manifest.id,
    launchWith: (descriptor) =>
      write({
        requests: [],
        descriptor: {
          schemaVersion: 1,
          kind: "agent-launch",
          command: "node",
          args: [],
          ...descriptor,
        },
      }),
    refuse: (message) => write({ ...read(), refusal: message }),
    requests: () => read().requests,
  };
  beforeEach(() => {
    agent.launchWith({});
    upsertConsent(manifest.id, []);
  });
  return agent;
}

const LISTING_COMMAND = ".local/bin/roubo-test-list-models";

/**
 * An agent whose command names its models: `m-alpha` and `m-beta`. The schema
 * takes each text for a model, and has a list of its own for the effort. The
 * command is in no folder of the PATH, but where the manifest says that it is:
 * a test file puts it there with `installListingCommand`.
 */
export const LISTING_AGENT = {
  id: "cursor-cli",
  name: "Cursor CLI",
  configSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      model: { type: "string", title: "Model" },
      effort: {
        type: "string",
        title: "Effort",
        oneOf: [
          { const: "low", title: "Low" },
          { const: "high", title: "High" },
        ],
      },
    },
  },
  agentInstallLocations: [`~/${LISTING_COMMAND}`],
  choiceProbes: {
    model: {
      command: path.basename(LISTING_COMMAND),
      args: ["m-alpha - Alpha\nm-beta - Beta"],
      parse: "dash-line-pairs",
    },
  },
} satisfies AgentManifest;

/** Install the command of `LISTING_AGENT` for the tests of the file. */
export function installListingCommand(): void {
  beforeAll(() => {
    const file = path.join(os.homedir(), LISTING_COMMAND);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '#!/bin/sh\nexec /bin/echo "$@"\n', { mode: 0o755 });
  });
}

/** The model of `LISTING_AGENT` in a schema that has the models of the command. */
export const LISTED_MODEL = {
  ...LISTING_AGENT.configSchema.properties.model,
  oneOf: [
    { const: "m-alpha", title: "Alpha" },
    { const: "m-beta", title: "Beta" },
  ],
};

/** The wiring of an agent that posts its waiting events with its session id. */
export const HTTP_HOOK: NotificationWiring = {
  kind: "http-hook",
  event: "waiting",
  carrier: {
    workspaceWrite: {
      relPath: ".acme/settings.json",
      format: "json",
      ops: [{ op: "set", path: "hooks.Notification", value: [] }],
    },
  },
  correlation: { field: "session_id", source: "agent-native" },
};

/** The wiring of an agent that starts the notifier of the app, with `notifierToken`. */
export const SPAWNED_NOTIFIER: NotificationWiring = {
  kind: "spawned-notifier",
  event: "turn-complete",
  carrier: { args: ["--notify", "{{notifier}} {{sessionId}}"] },
  payload: "json-arg",
  correlation: { source: "template", template: "token-{{sessionId}}" },
};

/** The token that an agent with `SPAWNED_NOTIFIER` sends for its session. */
export const notifierToken = (sessionId: string): string => `token-${sessionId}`;
