import { describe, expect, it } from "vitest";
import { BuildFileSchema, BuildRecordSchema, NotesFileSchema } from "./update-contracts.js";

const buildFile = {
  url: "https://example.com/roubo-1.2.0.zip",
  name: "1.2.0",
  notes: "",
  pub_date: "2026-01-02T03:04:05Z",
  size: 1024,
  sha256: "a".repeat(64),
};

const contracts = [
  { name: "BuildFile", schema: BuildFileSchema, value: buildFile },
  {
    name: "NotesFile",
    schema: NotesFileSchema,
    value: { version: "1.2.0", reviewed: false, body: "A faster start." },
  },
  {
    name: "BuildRecord",
    schema: BuildRecordSchema,
    value: {
      recordFormat: 1,
      version: "1.2.0",
      kind: "stable",
      buildDate: "2026-01-02T03:04:05Z",
      stateFormat: 1,
      ...buildFile,
    },
  },
];

describe("PU-TC-078: the update contracts change only by added fields", () => {
  it.each(contracts)("$name keeps a field that it does not know", ({ schema, value }) => {
    const later = { ...value, addedLater: { by: "a later build" } };
    expect(schema.parse(later)).toEqual(later);
  });

  it.each(
    contracts.flatMap(({ name, schema, value }) =>
      Object.keys(value).map((field) => ({ name, schema, value, field })),
    ),
  )("$name refuses a value without $field", ({ schema, value, field }) => {
    const lacking = Object.fromEntries(Object.entries(value).filter(([key]) => key !== field));
    const paths = schema.safeParse(lacking).error?.issues.map((issue) => issue.path);
    expect(paths).toEqual([[field]]);
  });
});
