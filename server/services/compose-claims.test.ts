import { afterEach, describe, expect, it, vi } from "vitest";
import { hasOnlyVolumesOfStart, noteVolumes } from "./compose-claims.js";

const reader = (readFolders: () => Promise<string[]>) => ({
  readComposeProjectFolders: readFolders,
  readComposeProjectVolumes: async () => ["data at 1"],
});

afterEach(() => vi.useRealTimers());

describe("the note of the volumes that a start left (#2047)", () => {
  it("counts a volume as not the one of Roubo when Docker did not answer", async () => {
    const docker = reader(() => Promise.reject(new Error("no Docker")));
    const noted = noteVolumes("failed", docker);

    expect(await hasOnlyVolumesOfStart("failed", docker)).toBe(false);
    await noted;
  });

  it("does not hold up a start for good when Docker hangs", async () => {
    vi.useFakeTimers();
    const docker = reader(() => new Promise(() => {}));
    const noted = noteVolumes("hung", docker);
    const isOfStart = hasOnlyVolumesOfStart("hung", docker);

    await vi.runAllTimersAsync();

    await noted;
    expect(await isOfStart).toBe(false);
  });
});
