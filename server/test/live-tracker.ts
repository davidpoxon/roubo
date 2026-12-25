// A real integration plugin for a route test, whose issues are in a file. The
// server calls it as it calls the plugin of GitHub.
import fs from "node:fs";
import path from "node:path";
import { beforeEach } from "vitest";
import type { NormalizedComment, NormalizedIssue, PluginManifest } from "@roubo/shared";
import { makeIssue } from "../../shared/test/issues.js";
import { upsertConsent } from "../services/plugin-consent-state.js";
import * as pluginManager from "../services/plugin-manager.js";
import { useLivePlugins, type LiveManifest } from "./live-plugins.js";

interface TrackerFile {
  issues: NormalizedIssue[];
  comments: Record<string, NormalizedComment[]>;
  template: NormalizedIssue;
  calls: { method: string; params: unknown }[];
  refusals: Record<string, string>;
  hangs: string[];
  answers: Record<string, unknown>;
  login: { slot: string; token: string } | null;
}

export interface LiveTracker {
  /** The id of the plugin, for `integration.plugin` of a project. */
  id: string;
  /** Put an open issue with this id in the tracker, which a user can close. */
  open(externalId: string, fields?: Partial<NormalizedIssue>): void;
  /** Put a closed issue with this id in the tracker, which a user can reopen. */
  closed(externalId: string, fields?: Partial<NormalizedIssue>): void;
  /** Put an issue with a comment of `octocat` in the tracker. */
  addWithComment(issue: Partial<NormalizedIssue>, comment: string): void;
  /** The issue as the tracker has it now. */
  issue(externalId: string): NormalizedIssue;
  /** Each request of the server for a method that the tracker has, in order. */
  calls(): TrackerFile["calls"];
  /** The parameters of the requests for this method, in order. */
  callsOf(method: string): unknown[];
  /** Let each request of this method fail with this message. */
  refuse(method: string, message: string): void;
  /** Give no answer to each request of this method. */
  hang(method: string): void;
  /**
   * Answer each request of this method with this value. It gives the tracker a
   * method that it does not have, or takes the place of one that it has.
   */
  answer(method: string, value: unknown): void;
  /**
   * Accept this token only, which `validateConfig` asks the host for. The
   * manifest must declare the slot.
   */
  acceptToken(slot: string, token: string): void;
  /** Stop the tracker as a user does, or let it crash until the server gives it up. */
  stop(as: "disabled" | "errored"): Promise<void>;
  /** Start the tracker that a test stopped. */
  start(): Promise<void>;
}

/**
 * Install and start a tracker with this id, and with these fields in its
 * manifest. Each test starts with no issue and with the consent for the plugin.
 */
export function useLiveTracker(id: string, manifest: Partial<PluginManifest> = {}): LiveTracker {
  const plugins = useLivePlugins("tracker", [
    {
      id,
      kind: "integration",
      capabilities: { supportsCreateIssue: true, supportsBlockingLinks: true },
      ...manifest,
    } as LiveManifest,
  ]);
  const file = () => path.join(plugins.dirOf(id), "tracker.json");
  const read = () => JSON.parse(fs.readFileSync(file(), "utf8")) as TrackerFile;
  const change = (edit: (state: TrackerFile) => void) => {
    const state = read();
    edit(state);
    fs.writeFileSync(file(), JSON.stringify(state));
  };
  const put = (issue: NormalizedIssue) =>
    change((state) => {
      state.issues = [...state.issues.filter((i) => i.externalId !== issue.externalId), issue];
    });
  beforeEach(() => {
    const template = makeIssue({ integrationId: id, allowedTransitions: ["close"] });
    const empty: TrackerFile = {
      issues: [],
      comments: {},
      template,
      calls: [],
      refusals: {},
      hangs: [],
      answers: {},
      login: null,
    };
    fs.writeFileSync(file(), JSON.stringify(empty));
    upsertConsent(id, []);
  });
  return {
    id,
    open: (externalId, fields) =>
      put(makeIssue({ integrationId: id, externalId, allowedTransitions: ["close"], ...fields })),
    closed: (externalId, fields) =>
      put(
        makeIssue({
          integrationId: id,
          externalId,
          currentState: "closed",
          allowedTransitions: ["reopen"],
          ...fields,
        }),
      ),
    addWithComment(fields, body) {
      const issue = makeIssue({ integrationId: id, ...fields });
      put(issue);
      change((state) => {
        state.comments[issue.externalId] = [
          {
            externalId: "1",
            author: { externalId: "octocat", displayName: "octocat" },
            body,
            createdAt: issue.updatedAt,
            updatedAt: issue.updatedAt,
          },
        ];
      });
    },
    issue(externalId) {
      const found = read().issues.find((issue) => issue.externalId === externalId);
      if (!found) throw new Error(`the tracker has no issue ${externalId}`);
      return found;
    },
    calls: () => read().calls,
    callsOf: (method) =>
      read()
        .calls.filter((call) => call.method === method)
        .map((call) => call.params),
    refuse: (method, message) => change((state) => void (state.refusals[method] = message)),
    hang: (method) => change((state) => void state.hangs.push(method)),
    answer: (method, value) => change((state) => void (state.answers[method] = value)),
    stop: (as) => (as === "disabled" ? pluginManager.disable(id) : plugins.crash(id)),
    start: () => plugins.start(id),
    acceptToken: (slot, token) => change((state) => void (state.login = { slot, token })),
  };
}
