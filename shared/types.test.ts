import { describe, it, expect } from "vitest";
import { GLOBAL_DEFAULT_JIG_ID, DEFAULT_JIG_SETTINGS } from "./types.js";

describe("jig type exports", () => {
  it("GLOBAL_DEFAULT_JIG_ID is the sentinel string", () => {
    expect(GLOBAL_DEFAULT_JIG_ID).toBe("__global_default__");
  });

  it("DEFAULT_JIG_SETTINGS has autoInject and autoExecute true with no defaultJigId", () => {
    expect(DEFAULT_JIG_SETTINGS.autoInject).toBe(true);
    expect(DEFAULT_JIG_SETTINGS.autoExecute).toBe(true);
    expect(DEFAULT_JIG_SETTINGS).not.toHaveProperty("defaultJigId");
  });
});
