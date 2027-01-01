import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HEAD_FORMAT, STEPS, type StateFiles, type Step } from "./registry.js";
import { returnStatement } from "./return-statement.js";

const FIXTURES = new URL("./__fixtures__/", import.meta.url);

/**
 * The state before a step, in `step-<to>-<what it shows>.json`. `dropped` has the
 * place of each field that the `drops` of the step name: the file, then the keys.
 */
interface StepFixture {
  files: Record<string, unknown>;
  dropped?: string[][];
}

function fixturesOf(step: Step): StepFixture[] {
  return readdirSync(FIXTURES)
    .filter((name) => name.startsWith(`step-${step.to}-`))
    .map((name) => JSON.parse(readFileSync(new URL(name, FIXTURES), "utf-8")) as StepFixture);
}

/** The input of a step. It is a copy, so a step that changes its input cannot change the fixture. */
function filesOf({ files }: StepFixture): StateFiles {
  return new Map(Object.entries(structuredClone(files)));
}

/** A copy of the files without the fields at these places. */
function without(files: StateFiles, places: string[][] = []): Record<string, unknown> {
  const copy = structuredClone(Object.fromEntries(files));
  for (const place of places) {
    let parent: Record<string, unknown> | undefined = copy;
    for (const key of place.slice(0, -1)) {
      parent = parent?.[key] as Record<string, unknown> | undefined;
    }
    if (parent) Reflect.deleteProperty(parent, place[place.length - 1]);
  }
  return copy;
}

// A file name has an extension or a slash, and a field name is in camel case or
// has an underscore. A field name of one plain word looks like any other word.
const FILE_OR_FIELD_NAME = /\w\.\w|[/_`]|\b[a-z]+[A-Z]/;

const noChange = (files: StateFiles): StateFiles => files;

function twoWay(to: number, ...drops: string[]): Step {
  return { to, title: "A step.", root: "roubo", touches: [], up: noChange, down: noChange, drops };
}

function oneWay(to: number): Step {
  return { to, title: "A step.", root: "roubo", touches: [], up: noChange, oneWay: "A reason." };
}

describe("the step registry", () => {
  it("numbers its steps from 1 up to the head format, with a fixture for each", () => {
    expect(STEPS.map((step) => step.to)).toEqual(
      Array.from({ length: HEAD_FORMAT }, (_, index) => index + 1),
    );
    expect(STEPS.filter((step) => fixturesOf(step).length === 0)).toEqual([]);
  });

  it("PU-TC-057: gives each fixture back after the up and the down of a step, or says why it cannot", () => {
    const twoWaySteps = STEPS.filter((step) => step.down !== undefined);
    const roundTrips = twoWaySteps.flatMap((step) =>
      fixturesOf(step).map((fixture) => {
        const { dropped } = fixture;
        const after = step.down(step.up(filesOf(fixture)));
        return {
          before: without(filesOf(fixture), dropped),
          after: without(after, dropped),
          unnamedLoss: dropped !== undefined && step.drops.length === 0,
        };
      }),
    );
    expect(roundTrips.map(({ after }) => after)).toEqual(roundTrips.map(({ before }) => before));
    expect(roundTrips.filter(({ unnamedLoss }) => unnamedLoss)).toEqual([]);
    expect(twoWaySteps.filter((step) => !Array.isArray(step.drops))).toEqual([]);
    const drops = twoWaySteps.flatMap((step) => step.drops);
    expect(drops.filter((text) => FILE_OR_FIELD_NAME.test(text))).toEqual([]);

    const oneWaySteps = STEPS.filter((step) => step.down === undefined);
    expect(oneWaySteps.filter((step) => !step.oneWay?.trim())).toEqual([]);
  });

  it("changes no input in the up or the down of a step", () => {
    for (const step of STEPS) {
      for (const fixture of fixturesOf(step)) {
        const input = filesOf(fixture);
        const result = step.up(input);
        expect(input).toEqual(filesOf(fixture));

        const resultBefore = structuredClone(result);
        step.down?.(result);
        expect(result).toEqual(resultBefore);
      }
    }
  });

  it("adopts state with no format number as it is, with no way back", () => {
    const [step1] = STEPS;

    for (const fixture of fixturesOf(step1)) {
      expect(step1.up(filesOf(fixture))).toEqual(filesOf(fixture));
    }
    expect(returnStatement(1, 0)).toEqual({ isOlder: true, blocked: true, drops: [] });
  });
});

describe("PU-TC-042 returnStatement", () => {
  const LAYOUT = "the saved layout of each bench window";
  const ORDER = "the order of the pinned projects";
  const steps = [oneWay(1), twoWay(2), twoWay(3, ORDER), twoWay(4), twoWay(5, LAYOUT)];

  it("names no loss between two equal formats", () => {
    expect(returnStatement(5, 5, steps)).toEqual({ isOlder: false, blocked: false, drops: [] });
  });

  it("leaves out the step that leads to the older format, and each step after the newer one", () => {
    expect(returnStatement(5, 3, steps)).toEqual({
      isOlder: true,
      blocked: false,
      drops: [LAYOUT],
    });
    expect(returnStatement(4, 3, steps)).toEqual({ isOlder: true, blocked: false, drops: [] });
  });

  it("names the losses from the newest step to the oldest, as the steps run in a return", () => {
    expect(returnStatement(5, 2, steps)).toEqual({
      isOlder: true,
      blocked: false,
      drops: [LAYOUT, ORDER],
    });
  });

  it("keeps the order of the losses of one step", () => {
    const more = [...steps, twoWay(6, "the colour of each bench", "the size of each pane")];
    expect(returnStatement(6, 3, more).drops).toEqual([
      "the colour of each bench",
      "the size of each pane",
      LAYOUT,
    ]);
  });

  it("is blocked when a one-way step stands between the two formats", () => {
    expect(returnStatement(3, 0, steps)).toEqual({ isOlder: true, blocked: true, drops: [ORDER] });
  });

  it("refuses a format that no step leads to, because it cannot know the losses", () => {
    expect(() => returnStatement(6, 5, steps)).toThrow(RangeError);
  });
});
