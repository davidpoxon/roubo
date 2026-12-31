import { describe, expect, it } from "vitest";
import { step2 } from "./step-2.js";

function up(file: string, content: unknown): unknown {
  return step2.up(new Map([[file, content]])).get(file);
}

describe("step 2 on a bench of state.json", () => {
  it.each([
    [
      "fills the plugin and the id of an issue from before the plugins",
      { assignedIssue: { number: 42, title: "Fix it" } },
      {
        assignedIssue: {
          number: 42,
          title: "Fix it",
          integrationId: "github-com",
          externalId: "42",
        },
      },
    ],
    [
      "keeps an issue that has both",
      { assignedIssue: { integrationId: "jira-cloud", externalId: "PROJ-7", title: "Fix it" } },
      { assignedIssue: { integrationId: "jira-cloud", externalId: "PROJ-7", title: "Fix it" } },
    ],
    [
      "renames the blueprint keys",
      { injectedBlueprintId: "default", injectedBlueprintSource: "project" },
      { injectedJigId: "default", injectedJigSource: "project" },
    ],
    [
      "keeps the jig of a bench that has both keys",
      { injectedBlueprintId: "old", injectedJigId: "new" },
      { injectedJigId: "new" },
    ],
    [
      "renames the notification types from before the agent plugins",
      { notifications: [{ type: "claude-exited" }, { type: "claude-waiting" }, { type: "other" }] },
      { notifications: [{ type: "agent-exited" }, { type: "agent-waiting" }, { type: "other" }] },
    ],
    ["drops the retired delivery fields", { id: 1, deliveryKernel: "old", gatePin: {} }, { id: 1 }],
  ])("%s", (_, bench, expected) => {
    const content = { benches: [bench], schemaVersion: 1 };
    expect(up("state.json", content)).toEqual({ benches: [expected], schemaVersion: 1 });
  });
});

it.each([
  "inspection-complete",
  "delivery-jam",
  "delivery-decision",
  "delivery-crosscheck",
  "delivery-sitting",
  "teardown-blocked",
  "sync-error",
])("step 2 drops a notification of the type %s", (type) => {
  const other = { type: "agent-exited" };
  expect(up("state.json", { benches: [{ notifications: [{ type }, other] }] })).toEqual({
    benches: [{ notifications: [other] }],
  });
});

describe("step 2 on settings.json", () => {
  it.each([
    [
      "renames the blueprint settings",
      { blueprints: { autoInject: false, defaultBlueprintId: "cleanup" } },
      { jigs: { autoInject: false, defaultJigId: "cleanup" } },
    ],
    [
      "keeps the jig settings of a file that has both",
      { blueprints: { defaultBlueprintId: "old" }, jigs: { defaultJigId: "new" } },
      { jigs: { defaultJigId: "new" } },
    ],
    [
      "drops a setting with no value",
      { agentTools: null, benches: { maxGlobal: null } },
      { benches: {} },
    ],
  ])("%s", (_, settings, expected) => {
    expect(up("settings.json", { theme: "dark", ...settings })).toEqual({
      theme: "dark",
      ...expected,
    });
  });
});
