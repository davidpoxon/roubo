// Real agent plugins for a route test.
import { useLivePlugins, type LiveManifest } from "./live-plugins.js";

export type AgentManifest = Omit<LiveManifest, "kind">;

/** Install and start these agents for all the tests of the file. */
export function useLiveAgents(manifests: AgentManifest[]): void {
  useLivePlugins(
    "agent-echo",
    manifests.map((manifest) => ({ ...manifest, kind: "agent" })),
  );
}
