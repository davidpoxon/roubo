import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as YAML from "yaml";
import { COVERED_FILES, type CoveredFile } from "./covered-files.js";

/** The fixture of an entry: a file as the newest build writes it, with each key that it can have. */
function writtenFile({ id, encoding }: CoveredFile): unknown {
  const text = readFileSync(new URL(`./__fixtures__/${id}.${encoding}`, import.meta.url), "utf-8");
  return encoding === "yaml" ? YAML.parse(text) : JSON.parse(text);
}

describe("the covered state files", () => {
  it("are the files and folders whose shape the numbered steps change", () => {
    expect(COVERED_FILES.map(({ root, path, kind }) => `${root} ${kind} ${path}`)).toEqual([
      "roubo file projects.json",
      "roubo file state.json",
      "roubo file settings.json",
      "roubo file auth.json",
      "roubo file plugins-consent.json",
      "roubo file plugins-state.json",
      "roubo file plugins-provenance.json",
      "roubo file marketplace-sources.json",
      "roubo folder permissions",
      "roubo folder integrations",
      "roubo folder agents",
      "roubo folder gate-overrides",
      "userData file window-layout.json",
    ]);
  });

  // A schema drops a key that it does not know, so an equal result also shows
  // that the schema has each key of the file.
  it.each(COVERED_FILES)("keep each key of $path as the newest build writes it", (file) => {
    const written = writtenFile(file);

    expect(file.schema.parse(written)).toEqual(written);
  });
});
