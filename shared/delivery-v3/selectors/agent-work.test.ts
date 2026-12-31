// What an agent does right now (DCB-FR-085), from the activity that the kernel
// writes beside the record. The texts of the record are in agent-places.test.ts.
import { describe, expect, it } from "vitest";
import { secondsAfter } from "../../test/time.js";
import type { AgentActivity } from "../activity";
import { ACTIVITY_STALE_SECONDS, selectAgentNow } from "./agent-work";

const NOW = "2026-12-15T10:00:00.000Z";
const at = (seconds: number) => secondsAfter(NOW, seconds);
const WORK = { dispatch: "d-1", works: true };

const told = (patch: Partial<AgentActivity> = {}, age = 2) => ({
  at: at(-age),
  agents: [{ dispatch: "d-1", kind: "test", label: null, since: at(-40), said: null, ...patch }],
});

describe("DCB-FR-085 what an agent does right now", () => {
  it("says the kind of the work in words, with its time and the last message", () => {
    expect(selectAgentNow(WORK, told({ said: "All 14 tests pass." }), NOW)).toEqual({
      text: "Runs the tests",
      since: at(-40),
      age: "40 s",
      said: "All 14 tests pass.",
    });
  });

  it.each([
    [{ label: "Run the delivery tests" }, "Run the delivery tests"],
    [{ kind: "think" }, "Thinks"],
    // A kind of a later kernel.
    [{ kind: "deploy" }, "Works"],
    [{ kind: "constructor" }, "Works"],
  ])("reads %j as %s", (patch, text) => {
    expect(selectAgentNow(WORK, told(patch), NOW)?.text).toBe(text);
  });

  it("tells nothing once the kernel no longer writes the activity", () => {
    expect(selectAgentNow(WORK, told({}, ACTIVITY_STALE_SECONDS), NOW)).not.toBeNull();
    expect(selectAgentNow(WORK, told({}, ACTIVITY_STALE_SECONDS + 1), NOW)).toBeNull();
    expect(selectAgentNow(WORK, { ...told(), at: "no time" }, NOW)).toBeNull();
  });

  it("tells nothing of an agent that waits, of another agent or with no activity", () => {
    expect(selectAgentNow({ ...WORK, works: false }, told(), NOW)).toBeNull();
    expect(selectAgentNow({ ...WORK, dispatch: "d-2" }, told(), NOW)).toBeNull();
    expect(selectAgentNow(WORK, null, NOW)).toBeNull();
  });
});
