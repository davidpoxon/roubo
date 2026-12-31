import type { StateFiles, TwoWayStep } from "./step.js";

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The fields that an earlier version stored for the retired delivery contract. */
const RETIRED_BENCH_FIELDS = new Set([
  "deliveryKernel",
  "gatePin",
  "deliveryControlQueue",
  "deliveryControlSeq",
  "deliverySitting",
  "deliveryFirstSeenBlocking",
  "deliveryFirstSeenBlockingClass",
  "deliveryCrossCheckMemory",
]);

/** The types of a notification from before the agent plugins. */
const RENAMED_NOTIFICATION_TYPES = new Map<unknown, string>([
  ["claude-exited", "agent-exited"],
  ["claude-waiting", "agent-waiting"],
]);

/** The types of a notification of a feature that is gone. */
const RETIRED_NOTIFICATION_TYPES = new Set<unknown>([
  "inspection-complete",
  "delivery-jam",
  "delivery-decision",
  "delivery-crosscheck",
  "delivery-sitting",
  "teardown-blocked",
  "sync-error",
]);

const isRetiredNotification = (value: unknown): boolean =>
  isFields(value) && RETIRED_NOTIFICATION_TYPES.has(value.type);

/** An issue of a bench from before the plugins has a number and a title only. */
function issue(value: unknown): unknown {
  if (!isFields(value) || (value.integrationId && value.externalId)) return value;
  const { integrationId, externalId, number } = value;
  return {
    ...value,
    integrationId: integrationId ?? "github-com",
    externalId: externalId ?? String(number ?? ""),
  };
}

function notification(value: unknown): unknown {
  if (!isFields(value)) return value;
  return { ...value, type: RENAMED_NOTIFICATION_TYPES.get(value.type) ?? value.type };
}

function bench(value: unknown): unknown {
  if (!isFields(value)) return value;
  const { injectedBlueprintId, injectedBlueprintSource, ...rest } = value;
  const changed: Fields = Object.fromEntries(
    Object.entries(rest).filter(([field]) => !RETIRED_BENCH_FIELDS.has(field)),
  );
  if (typeof injectedBlueprintId === "string") changed.injectedJigId ??= injectedBlueprintId;
  if (typeof injectedBlueprintSource === "string") {
    changed.injectedJigSource ??= injectedBlueprintSource;
  }
  if ("assignedIssue" in changed) changed.assignedIssue = issue(changed.assignedIssue);
  if (Array.isArray(changed.notifications)) {
    changed.notifications = changed.notifications
      .filter((each) => !isRetiredNotification(each))
      .map(notification);
  }
  return changed;
}

function state(content: unknown): unknown {
  if (!isFields(content) || !Array.isArray(content.benches)) return content;
  return { ...content, benches: content.benches.map(bench) };
}

/** A setting with no value: an earlier version could store null for it. */
const withoutNulls = (fields: Fields): Fields =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null));

function settings(content: unknown): unknown {
  if (!isFields(content)) return content;
  const { blueprints, ...rest } = content;
  const changed = withoutNulls(rest);
  if (isFields(blueprints)) {
    const { defaultBlueprintId, ...jigs } = blueprints;
    const defaultJig =
      typeof defaultBlueprintId === "string" ? { defaultJigId: defaultBlueprintId } : {};
    changed.jigs = { ...defaultJig, ...jigs, ...(isFields(changed.jigs) ? changed.jigs : {}) };
  }
  for (const group of ["jigs", "benches"]) {
    const fields = changed[group];
    if (isFields(fields)) changed[group] = withoutNulls(fields);
  }
  return changed;
}

const CHANGES = new Map([
  ["state.json", state],
  ["settings.json", settings],
]);

/**
 * Takes over the corrections that the server made at each read of old content, so that a
 * read only parses. It also covers the defaults that the schemas of `projects.json` and
 * `permissions` got then: a file of theirs does not change.
 *
 * A build of format 1 also reads the new shape, so the `down` changes no file.
 */
export const step2: TwoWayStep = {
  to: 2,
  title: "benches and settings of older versions",
  root: "roubo",
  touches: ["state.json", "settings.json", "projects.json", "permissions"],
  up: (files): StateFiles =>
    new Map([...files].map(([file, content]) => [file, CHANGES.get(file)?.(content) ?? content])),
  down: (files) => files,
  drops: ["The data and the notices of features that a much older version of Roubo had."],
};
