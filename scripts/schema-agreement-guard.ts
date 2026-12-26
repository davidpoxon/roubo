// SchemaAgreementGuard (issue #1892). The zod schemas under shared/ are what
// the app enforces. Five kinds of committed file say the same thing a second
// time, by hand, and nothing in the app reads them against zod:
//
//   - schema/roubo-config.schema.json and schema/roubo-plugin.schema.json, the
//     hand-written JSON Schemas that an editor uses. The schema-drift gate
//     exempts them, so a key that zod gained or lost stays wrong there (#1442).
//   - the `benches` field table and example of docs/configuration.md (#1436).
//   - shared/delivery-v3/schemas/, the copied schemas of observation contracts
//     3.2.0, 3.1.0 and 3.0.0 (DCB-TC-003, DCB-TC-165, DCB-NFR-012). Each is pinned by
//     its sha256. Roubo reads the contract through its own zod types, so a copy
//     and a type can come to give two verdicts.
//   - schema/delivery-record.schema.json and schema/delivery-event.schema.json,
//     the published contract: no field that it requires may name an agent
//     (SB-TC-018).
//   - docs/specifications/<slug>/work-units.json, the committed work units
//     (#800, #803).
//
// These checks were tests until #1892. Their subject is a document, and not
// what the app does, so they run in the `schema-drift` job of CI.
//
// Run with: npm run lint:schema-agreement  (executes via tsx, the repo's TS runner)

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import * as YAML from "yaml";
import { z } from "zod";
import { BenchesConfigSchema, RouboConfigSchema } from "../shared/config-schema.ts";
import {
  DELIVERY_V3_CONTROL_READ_RESPONSE_SCHEMA_ID,
  DELIVERY_V3_CONTROL_SCHEMA_ID,
  DELIVERY_V3_EVENT_SCHEMA_ID,
  DELIVERY_V3_RECORD_SCHEMA_ID,
  DELIVERY_V3_CONTRACTS,
  DELIVERY_V3_READ_CONTRACT,
  DELIVERY_V3_READ_CONTRACTS,
  V3_CONTROL_KINDS,
  V3_CONTROL_KINDS_3_0,
  type DeliveryV3ControlKind,
  type DeliveryV3ReadContract,
} from "../shared/delivery-v3/contract.ts";
import { writtenControl } from "../shared/delivery-v3/test/written-controls.ts";
import {
  AGENT_CLI_COMMAND_MAX_LENGTH,
  AgentCliStepSchema,
  ChoiceProbeParseModeSchema,
  PermissionRuleTierSchema,
  PluginManifestSchema,
  isValidAgentInstallLocation,
} from "../shared/plugin-manifest-schema.ts";
import { validateWorkUnits } from "../shared/work-units-contract.ts";
import { jsonSchemaKeyDiff, type SchemaNode } from "./lib/json-schema-agreement.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => readFileSync(resolve(repoRoot, rel), "utf8");
const readJson = (rel: string): unknown => JSON.parse(read(rel)) as unknown;

type Json = Record<string, unknown>;
// A nested object of a hand-written schema, by its keys. A key that is missing
// gives an empty object, so the assertion that follows reports it.
function at(node: unknown, ...keys: string[]): Json {
  let current = node;
  for (const key of keys) current = (current as Json | undefined)?.[key];
  return (current ?? {}) as Json;
}

const problems: string[] = [];

// One expectation of a file. A failed assertion, or a read of a key that is
// not there, is a problem of that file and does not stop the other checks.
function expectation(file: string, name: string, run: () => void): void {
  try {
    run();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    problems.push(`${file}: ${name}\n${message.replace(/^/gm, "      ")}`);
  }
}

// ── schema/roubo-config.schema.json and docs/configuration.md ──

const CONFIG_SCHEMA = "schema/roubo-config.schema.json";
const CONFIG_DOCS = "docs/configuration.md";

// `io: "input"` so that keys with a zod default (components, ports) count as
// optional, which is what a roubo.yaml author sees.
for (const difference of jsonSchemaKeyDiff(
  z.toJSONSchema(RouboConfigSchema, { io: "input" }) as SchemaNode,
  readJson(CONFIG_SCHEMA) as SchemaNode,
)) {
  problems.push(`${CONFIG_SCHEMA}: ${difference}`);
}

const benchesKeys = Object.keys(BenchesConfigSchema.shape).sort();
const docs = read(CONFIG_DOCS);
const benchesStart = docs.indexOf("## `benches` (required)");
if (benchesStart === -1) {
  problems.push(`${CONFIG_DOCS}: no \`benches\` section.`);
} else {
  // The section runs from its heading to the next horizontal rule.
  const benchesEnd = docs.indexOf("\n---\n", benchesStart);
  const section = docs.slice(benchesStart, benchesEnd === -1 ? undefined : benchesEnd);
  expectation(CONFIG_DOCS, "the field table of `benches` lists the keys of the zod schema", () => {
    const rows = [...section.matchAll(/^\| `([A-Za-z]+)` +\|/gm)].map((match) => match[1]);
    assert.deepEqual(rows.sort(), benchesKeys);
  });
  expectation(CONFIG_DOCS, "the example of `benches` parses", () => {
    const example = /```yaml\n([\s\S]*?)```/.exec(section)?.[1];
    assert.ok(example !== undefined, "the section has no yaml example");
    const parsed = YAML.parse(example) as { benches?: unknown };
    const result = BenchesConfigSchema.safeParse(parsed.benches);
    assert.deepEqual(result.success ? [] : result.error.issues, []);
  });
}

// ── schema/roubo-plugin.schema.json ──

const PLUGIN_SCHEMA = "schema/roubo-plugin.schema.json";
const plugin = readJson(PLUGIN_SCHEMA) as Json;
const pluginProperties = at(plugin, "properties");
const pluginRequired = (plugin.required ?? []) as string[];

for (const difference of jsonSchemaKeyDiff(
  z.toJSONSchema(PluginManifestSchema, { io: "input" }) as SchemaNode,
  plugin as SchemaNode,
)) {
  problems.push(`${PLUGIN_SCHEMA}: ${difference}`);
}

// The key walk above does not compare value constraints or the cross-field
// gates in the root `allOf`. The expectations below pin those.
const manifest = (name: string, run: () => void): void => expectation(PLUGIN_SCHEMA, name, run);

// The `allOf` entry that applies when the manifest carries `field`, and that
// then requires `kind: agent`.
function agentGateOf(field: string): Json | undefined {
  return ((plugin.allOf ?? []) as Json[]).find((entry) =>
    ((at(entry, "if").required ?? []) as string[]).includes(field),
  );
}
function assertGatedToAgent(field: string): void {
  const gate = agentGateOf(field);
  assert.ok(gate !== undefined, `no allOf entry gates ${field}`);
  assert.equal(at(gate, "then", "properties", "kind").const, "agent");
}
function assertOptional(field: string): void {
  assert.ok(!pluginRequired.includes(field), `${field} is required`);
}

// The patterns are pinned as literals, and the schema is asserted to carry
// exactly them. Building a RegExp out of the contents of a file is a
// regex-injection sink, and a pin is the stricter check: a rewritten pattern
// fails here even when it still accepts the samples.
const INSTALL_LOCATION_PATTERN = "^(?!.*[{][{])(?!.*/[.][.](?:/|$))(?:~/|/).+$";
const GUIDANCE_COMMAND_PATTERN = String.raw`^(?=[\s\S]*\S)[^\u0000-\u001f\u007f-\u009f\u2028\u2029]*$`;
const GUIDANCE_URL_PATTERN = String.raw`^[Hh][Tt][Tt][Pp][Ss]?://[^/?#:\s]`;

manifest("top-level metadata", () => {
  assert.equal(plugin.$schema, "http://json-schema.org/draft-07/schema#");
  assert.equal(plugin.title, "Roubo Plugin Manifest");
  assert.equal(plugin.type, "object");
  assert.equal(plugin.additionalProperties, false);
});
manifest("the required top-level keys", () => {
  assert.deepEqual(pluginRequired, [
    "id",
    "name",
    "version",
    "description",
    "kind",
    "roubo",
    "entry",
    "permissions",
  ]);
});
manifest("permissions requires its four categories and stays open", () => {
  const permissions = at(pluginProperties, "permissions");
  assert.deepEqual(permissions.required, ["network", "credentials", "filesystem", "processes"]);
  assert.equal(permissions.additionalProperties, true);
});
manifest("permissions declares the optional ports and docker categories", () => {
  const permissions = at(pluginProperties, "permissions");
  const categories = at(permissions, "properties");
  assert.ok(categories.ports !== undefined, "no ports category");
  assert.ok(categories.docker !== undefined, "no docker category");
  const required = permissions.required as string[];
  assert.ok(!required.includes("ports") && !required.includes("docker"));
});
manifest("kind accepts integration, component and agent", () => {
  assert.deepEqual(at(pluginProperties, "kind").enum, ["integration", "component", "agent"]);
});
manifest("an agent declares processes: false (#1030)", () => {
  const gate = ((plugin.allOf ?? []) as Json[]).find(
    (entry) => at(entry, "if", "properties", "kind").const === "agent",
  );
  assert.ok(gate !== undefined, "no allOf entry applies to kind: agent");
  assert.ok(((at(gate, "if").required ?? []) as string[]).includes("kind"));
  assert.deepEqual(at(gate, "then", "properties", "permissions", "properties").processes, {
    const: false,
  });
});
manifest("agentCompatibility is an optional object of minVersion, testedCeiling and probe", () => {
  const compatibility = at(pluginProperties, "agentCompatibility");
  assert.equal(compatibility.type, "object");
  assert.equal(compatibility.additionalProperties, false);
  const fields = at(compatibility, "properties");
  assert.deepEqual(Object.keys(fields).sort(), ["minVersion", "probe", "testedCeiling"]);
  assert.equal(at(fields, "minVersion").type, "string");
  assert.equal(at(fields, "testedCeiling").type, "string");
  assertOptional("agentCompatibility");
});
manifest("agentCompatibility.probe requires command, args and parse", () => {
  const probe = at(pluginProperties, "agentCompatibility", "properties", "probe");
  assert.equal(probe.type, "object");
  assert.equal(probe.additionalProperties, false);
  assert.deepEqual(probe.required, ["command", "args", "parse"]);
  const fields = at(probe, "properties");
  assert.deepEqual(Object.keys(fields).sort(), ["args", "command", "parse"]);
  assert.equal(at(fields, "command").type, "string");
  assert.equal(at(fields, "args").type, "array");
  assert.equal(at(fields, "parse").const, "semver");
});
manifest("choiceProbes is an optional map of strict directives (#1263)", () => {
  const choiceProbes = at(pluginProperties, "choiceProbes");
  assert.equal(choiceProbes.type, "object");
  assertOptional("choiceProbes");
  const probe = at(choiceProbes, "additionalProperties");
  assert.equal(probe.type, "object");
  assert.equal(probe.additionalProperties, false);
  assert.deepEqual(probe.required, ["command", "args", "parse"]);
  const fields = at(probe, "properties");
  assert.deepEqual(Object.keys(fields).sort(), ["args", "command", "parse"]);
  assert.equal(at(fields, "command").type, "string");
  assert.equal(at(fields, "args").type, "array");
  assert.deepEqual(at(fields, "parse").enum, ChoiceProbeParseModeSchema.options);
});
manifest("agentPermissionRuleTiers is an optional array gated to kind: agent (#1345)", () => {
  const tiers = at(pluginProperties, "agentPermissionRuleTiers");
  assert.equal(tiers.type, "array");
  assert.equal(tiers.minItems, 1);
  assert.equal(tiers.uniqueItems, true);
  assert.deepEqual(at(tiers, "items").enum, PermissionRuleTierSchema.options);
  assertOptional("agentPermissionRuleTiers");
  assertGatedToAgent("agentPermissionRuleTiers");
});
manifest("agentInstallGuidance is an optional object gated to kind: agent (APCC-NFR-003)", () => {
  const guidance = at(pluginProperties, "agentInstallGuidance");
  assert.equal(guidance.type, "object");
  assert.equal(guidance.additionalProperties, false);
  assert.equal(guidance.minProperties, 1);
  assertOptional("agentInstallGuidance");
  const steps = at(guidance, "properties");
  assert.deepEqual(Object.keys(steps).sort(), ["install", "update"]);
  for (const step of Object.values(steps) as Json[]) {
    assert.equal(step.additionalProperties, false);
    assert.equal(step.minProperties, 1);
    const fields = at(step, "properties");
    assert.deepEqual(Object.keys(fields).sort(), ["command", "url"]);
    assert.equal(at(fields, "command").maxLength, AGENT_CLI_COMMAND_MAX_LENGTH);
    assert.equal(at(fields, "command").pattern, GUIDANCE_COMMAND_PATTERN);
    assert.equal(at(fields, "url").pattern, GUIDANCE_URL_PATTERN);
  }
  assertGatedToAgent("agentInstallGuidance");
});
// The pattern of the schema and the rule of zod are two definitions. Each
// sample goes to both, and both must give the verdict that the sample names.
function assertOneVerdict(
  what: string,
  pattern: RegExp,
  zodAccepts: (sample: string) => boolean,
  samples: Record<string, boolean>,
): void {
  for (const [sample, accepted] of Object.entries(samples)) {
    const shown = JSON.stringify(sample);
    assert.equal(pattern.test(sample), accepted, `the ${what} pattern on ${shown}`);
    assert.equal(zodAccepts(sample), accepted, `the zod rule of the ${what} on ${shown}`);
  }
}

manifest("the patterns of agentInstallGuidance and zod give one verdict", () => {
  assertOneVerdict(
    "command",
    new RegExp(GUIDANCE_COMMAND_PATTERN),
    (command) => AgentCliStepSchema.safeParse({ command }).success,
    {
      "acme update": true,
      "acme update\nrm -rf ~": false,
      "   ": false,
      "\u2028acme install": false,
    },
  );
  assertOneVerdict(
    "url",
    new RegExp(GUIDANCE_URL_PATTERN),
    (url) => AgentCliStepSchema.safeParse({ url }).success,
    {
      "https://example.com": true,
      "javascript:alert(1)": false,
      "http:": false,
      "http:example.com": false,
      "http://?": false,
      "http://:80": false,
    },
  );
});
manifest("agentInstallLocations is an optional array gated to kind: agent (#1115)", () => {
  const locations = at(pluginProperties, "agentInstallLocations");
  assert.equal(locations.type, "array");
  assert.equal(locations.minItems, 1);
  assert.equal(at(locations, "items").type, "string");
  assert.equal(at(locations, "items").pattern, INSTALL_LOCATION_PATTERN);
  assertOptional("agentInstallLocations");
  assertGatedToAgent("agentInstallLocations");
});
manifest("the pattern of agentInstallLocations and zod give one verdict", () => {
  assertOneVerdict(
    "install location",
    new RegExp(INSTALL_LOCATION_PATTERN, "u"),
    isValidAgentInstallLocation,
    {
      "~/.local/bin/codex": true,
      "/opt/homebrew/bin/codex": true,
      "/usr/local/bin/codex": true,
      "bin/codex": false,
      codex: false,
      "/opt/homebrew/bin/../../../etc/codex": false,
      "~/../../etc/codex": false,
      "{{workspace}}/bin/codex": false,
      "~codex": false,
    },
  );
});
manifest("contractVersion and descriptorSchemaVersion are optional integers from 1", () => {
  for (const field of ["contractVersion", "descriptorSchemaVersion"]) {
    assert.equal(at(pluginProperties, field).type, "integer");
    assert.equal(at(pluginProperties, field).minimum, 1);
    assertOptional(field);
  }
});
manifest("lifecycle is an optional enum (#883)", () => {
  assert.equal(at(pluginProperties, "lifecycle").type, "string");
  assert.deepEqual(at(pluginProperties, "lifecycle").enum, ["long-running", "one-shot"]);
  assertOptional("lifecycle");
});
manifest("icon is an optional bounded string", () => {
  const icon = at(pluginProperties, "icon");
  assert.deepEqual(
    { type: icon.type, minLength: icon.minLength, maxLength: icon.maxLength },
    { type: "string", minLength: 1, maxLength: 16384 },
  );
  assertOptional("icon");
});
manifest("capabilities declares the tracker-action flags as optional booleans", () => {
  const capabilities = at(pluginProperties, "capabilities");
  assert.equal(capabilities.additionalProperties, false);
  const flags = at(capabilities, "properties");
  assert.deepEqual(Object.keys(flags).sort(), ["supportsBlockingLinks", "supportsCreateIssue"]);
  assert.equal(at(flags, "supportsCreateIssue").type, "boolean");
  assert.equal(at(flags, "supportsBlockingLinks").type, "boolean");
  assertOptional("capabilities");
});
manifest("defaultIntegrationConfig declares both excluded status lists", () => {
  const defaults = at(pluginProperties, "defaultIntegrationConfig");
  assert.equal(defaults.additionalProperties, false);
  assert.deepEqual(Object.keys(at(defaults, "properties")).sort(), [
    "excludedStatusCategories",
    "excludedStatuses",
  ]);
});

// ── shared/delivery-v3/schemas: the copied schemas of contracts 3.2.0, 3.1.0 and 3.0.0 ──

const COPIED_SCHEMAS = "shared/delivery-v3/schemas";
const V3_FIXTURES = "shared/delivery-v3/fixtures";
const COPIED_NAMES = [
  "delivery-record",
  "delivery-event",
  "delivery-control",
  "delivery-control-read-response",
];

// The sha256 of each copy, as the delivery core published it. A copy changes
// only with a new version of the contract, so a new hash goes with a new folder.
const COPIED_SHA256: Record<string, string> = {
  "delivery-record.schema.json": "1bd5bd3b154cf546832fe58f199c436a754c957190c7f7a548a9c0aaf19e7411",
  "delivery-event.schema.json": "5463fa1393456c5fccae3f4cdb83d426a91353a152aef3cd7fe37f9e9c56b387",
  "delivery-control.schema.json":
    "36e4693cd8045e683ab043fca430319b44c0389525d773deb104950d16dc5b2b",
  "delivery-control-read-response.schema.json":
    "f75612b11eead37f679d427722bf34b7c6092e4dbcd8706e3372a5c087b6763f",
  "3.1.0/delivery-record.schema.json":
    "bd1665a2c4cf3f3d95a58576efba3e8e1de27545d87445f35f96b93989688838",
  "3.1.0/delivery-event.schema.json":
    "e3eb5da687e1b7b78a4795838074748375486454c0d3356b38f8099afa03608e",
  "3.1.0/delivery-control.schema.json":
    "b9a9f0b97fe7c688423f0e9d8216f0df6c40d3e583a6b9d22c4540987054fc90",
  "3.1.0/delivery-control-read-response.schema.json":
    "2924ffbd3fa5c70ae3c307099a319789b391c165fb6ce6037ddb8a87f7d68eef",
  "3.0.0/delivery-record.schema.json":
    "9aebc35fd11b03effcc01abfc0971d7ef16297968a3ee8f6fd0f7d1134fc0f4e",
  "3.0.0/delivery-event.schema.json":
    "d50af22014b6e9e0e27fd87c47953e3b495a32303fc8ec6b6c80f1cb61838ebb",
  "3.0.0/delivery-control.schema.json":
    "4118b1f72f497615779d29066068daa3f9bcc63cf592e8f4d78d3554266c8572",
  "3.0.0/delivery-control-read-response.schema.json":
    "05f50c7cc97086cca0143659ae1ce504471ad575667f9daff24644a6a71df0dc",
};

// The copies of the newest contract are in the folder itself, and those of an
// older one in a folder with its version.
function copiedFile(name: string, version: string): string {
  const file = `${name}.schema.json`;
  return version === DELIVERY_V3_READ_CONTRACT ? file : `${version}/${file}`;
}

// RFC 3339 date-time, as the copied schemas name it.
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i;
const ajv = new Ajv2020({ allErrors: true, strict: false });
ajv.addFormat(
  "date-time",
  (value: string) => DATE_TIME.test(value) && !Number.isNaN(Date.parse(value)),
);
ajv.addFormat("uri", (value: string) => URL.canParse(value));

const copiedFiles = readdirSync(resolve(repoRoot, COPIED_SCHEMAS), { recursive: true })
  .map(String)
  .filter((file) => file.endsWith(".json"))
  .map((file) => file.replaceAll("\\", "/"))
  .sort();
for (const file of copiedFiles) ajv.addSchema(readJson(join(COPIED_SCHEMAS, file)) as object, file);

function copiedSchemaAccepts(name: string, version: string, value: unknown): boolean {
  const validate = ajv.getSchema(copiedFile(name, version));
  if (validate === undefined) throw new Error(`no copied schema ${name} of ${version}`);
  return validate(value) === true;
}

expectation(COPIED_SCHEMAS, "holds a copy of each of the four schemas of each contract", () => {
  assert.deepEqual(copiedFiles, Object.keys(COPIED_SHA256).sort());
});
for (const [file, sha256] of Object.entries(COPIED_SHA256)) {
  expectation(join(COPIED_SCHEMAS, file), "is byte for byte the published schema", () => {
    const bytes = readFileSync(resolve(repoRoot, COPIED_SCHEMAS, file));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256);
  });
}
expectation(COPIED_SCHEMAS, "has the ids that the zod types name", () => {
  const idOf = (name: string) =>
    at(readJson(join(COPIED_SCHEMAS, copiedFile(name, DELIVERY_V3_READ_CONTRACT)))).$id;
  assert.deepEqual(COPIED_NAMES.map(idOf), [
    DELIVERY_V3_RECORD_SCHEMA_ID,
    DELIVERY_V3_EVENT_SCHEMA_ID,
    DELIVERY_V3_CONTROL_SCHEMA_ID,
    DELIVERY_V3_CONTROL_READ_RESPONSE_SCHEMA_ID,
  ]);
});

// The contracts whose schema judges a value: the one that the value names. A
// read response names none, so each contract judges it. A later contract takes
// the controls of each older one, so it judges them too. A value of a version
// that Roubo does not know goes to the newest one.
function contractsOf(name: string, value: unknown): readonly DeliveryV3ReadContract[] {
  if (name === "delivery-control-read-response") return DELIVERY_V3_READ_CONTRACTS;
  const named = DELIVERY_V3_READ_CONTRACTS.find((version) => version === at(value).contract);
  if (named === undefined) return [DELIVERY_V3_READ_CONTRACT];
  return name === "delivery-control" ? contractsFrom(named) : [named];
}

/** The contract `version` and each later one. */
function contractsFrom(version: DeliveryV3ReadContract): readonly DeliveryV3ReadContract[] {
  return DELIVERY_V3_READ_CONTRACTS.slice(DELIVERY_V3_READ_CONTRACTS.indexOf(version));
}

const v3Fixtures = readdirSync(resolve(repoRoot, V3_FIXTURES))
  .filter((file) => file.endsWith(".json"))
  .map((file) => {
    const match = /^(delivery-[a-z-]+?)\.[a-z0-9-]+\.(valid|invalid)\.json$/.exec(file);
    if (!match) throw new Error(`a fixture name says its schema and its verdict: ${file}`);
    const value = readJson(join(V3_FIXTURES, file));
    const versions = contractsOf(match[1], value);
    return { file, schema: match[1], valid: match[2] === "valid", value, versions };
  });
for (const name of COPIED_NAMES) {
  for (const version of DELIVERY_V3_READ_CONTRACTS) {
    for (const valid of [true, false]) {
      const found = v3Fixtures.some(
        (fixture) =>
          fixture.schema === name && fixture.valid === valid && fixture.versions.includes(version),
      );
      if (found) continue;
      problems.push(
        `${V3_FIXTURES}: no ${valid ? "valid" : "invalid"} fixture of ${name} of ${version}.`,
      );
    }
  }
}
// The contract test gives the same fixtures to the zod types. A fixture that
// the two refuse or accept differently fails here or there.
for (const { file, schema, valid, value, versions } of v3Fixtures) {
  for (const version of versions) {
    expectation(
      join(V3_FIXTURES, file),
      `the copied schema of ${version} ${valid ? "accepts" : "refuses"} it`,
      () => {
        const accepted = copiedSchemaAccepts(schema, version, value);
        assert.equal(accepted, valid, JSON.stringify(ajv.errors));
      },
    );
  }
}

// A screen fixture is made by hand, and a browser test shows it as a real record.
for (const file of readdirSync(resolve(repoRoot, V3_FIXTURES, "screens"))) {
  if (!file.endsWith(".json")) continue;
  const { record } = readJson(join(V3_FIXTURES, "screens", file)) as Json;
  const version = DELIVERY_V3_READ_CONTRACTS.find((known) => known === at(record).contract);
  if (version === undefined) continue;
  expectation(
    join(V3_FIXTURES, "screens", file),
    `the copied schema of ${version} accepts its record`,
    () => {
      const accepted = copiedSchemaAccepts("delivery-record", version, record);
      assert.ok(accepted, JSON.stringify(ajv.errors));
    },
  );
}

// The kinds of control of each contract. Roubo writes no control in 3.2.0, which
// adds no kind: a delivery of 3.2.0 gets the controls of 3.1.0.
const CONTROL_KINDS: Record<DeliveryV3ReadContract, readonly DeliveryV3ControlKind[]> = {
  "3.0.0": V3_CONTROL_KINDS_3_0,
  "3.1.0": V3_CONTROL_KINDS,
  "3.2.0": V3_CONTROL_KINDS,
};
for (const version of DELIVERY_V3_READ_CONTRACTS) {
  const copied = join(COPIED_SCHEMAS, copiedFile("delivery-control", version));
  expectation(copied, "names the kinds of control that Roubo writes", () => {
    const kinds = at(readJson(copied), "properties", "kind").enum as string[];
    assert.deepEqual([...kinds].sort(), [...CONTROL_KINDS[version]].sort());
  });
}
for (const version of DELIVERY_V3_CONTRACTS) {
  for (const kind of CONTROL_KINDS[version]) {
    const control = writtenControl(kind, version);
    for (const judge of contractsFrom(version)) {
      const file = join(COPIED_SCHEMAS, copiedFile("delivery-control", judge));
      expectation(file, `accepts a written ${kind} control of ${version}`, () => {
        assert.ok(
          copiedSchemaAccepts("delivery-control", judge, control),
          JSON.stringify(ajv.errors),
        );
      });
    }
  }
}

// ── schema/delivery-record.schema.json and delivery-event.schema.json ──

interface PublishedSchema {
  items?: PublishedSchema;
  properties?: Record<string, PublishedSchema>;
  required?: string[];
  additionalProperties?: PublishedSchema | boolean;
  anyOf?: PublishedSchema[];
}

// Every field name that some object of a schema requires, with its path.
function requiredFields(schema: PublishedSchema, path: string): string[] {
  const found = (schema.required ?? []).map((key) => `${path}.${key}`);
  for (const [key, child] of Object.entries(schema.properties ?? {})) {
    found.push(...requiredFields(child, `${path}.${key}`));
  }
  if (schema.items) found.push(...requiredFields(schema.items, `${path}[]`));
  if (typeof schema.additionalProperties === "object") {
    found.push(...requiredFields(schema.additionalProperties, `${path}.*`));
  }
  for (const branch of schema.anyOf ?? []) found.push(...requiredFields(branch, path));
  return found;
}

// A field name that ties a record to one agent, one vendor or one way of
// running it.
const AGENT_SPECIFIC = new Set([
  "agent",
  "agents",
  "claude",
  "anthropic",
  "codex",
  "openai",
  "gpt",
  "gemini",
  "cursor",
  "copilot",
  "llm",
  "model",
  "prompt",
  "session",
  "terminal",
  "transcript",
  "cli",
  "command",
  "argv",
  "pid",
]);
function agentSpecific(path: string): boolean {
  const name = path.split(/[.[\]*]+/).pop() ?? "";
  return name.split(/[_\-$]+|(?=[A-Z])/).some((word) => AGENT_SPECIFIC.has(word.toLowerCase()));
}

for (const file of ["schema/delivery-record.schema.json", "schema/delivery-event.schema.json"]) {
  const required = requiredFields(readJson(file) as PublishedSchema, "$");
  if (required.length === 0) problems.push(`${file}: the schema requires no field.`);
  for (const path of required.filter(agentSpecific)) {
    problems.push(
      `${file}: the required field ${path} names an agent, a vendor or a way to run one.`,
    );
  }
}

// ── docs/specifications/<slug>/work-units.json ──

const SPECS = "docs/specifications";
const workUnitFiles = existsSync(resolve(repoRoot, SPECS))
  ? readdirSync(resolve(repoRoot, SPECS), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(SPECS, entry.name, "work-units.json"))
      .filter((file) => existsSync(resolve(repoRoot, file)))
  : [];
if (workUnitFiles.length === 0) problems.push(`${SPECS}: no committed work-units.json.`);
for (const file of workUnitFiles) {
  const result = validateWorkUnits(readJson(file));
  if (!result.ok) {
    problems.push(`${file}: not a valid work units file\n      ${JSON.stringify(result.errors)}`);
  }
}

if (problems.length > 0) {
  console.error(
    `Found ${problems.length} problem(s) between a hand-written file and the zod schemas. ` +
      "Correct the file, or the zod schema, so that the two agree.\n",
  );
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}

console.log(
  "The hand-written JSON Schemas, the benches docs, the copied delivery schemas, the published " +
    `contract and ${workUnitFiles.length} committed work units file(s) agree with the zod schemas.`,
);
