import fs from "node:fs";
import path from "node:path";
import { vi } from "vitest";

/**
 * Runs `write`, and gives each flush and each rename of it in order, with the paths below
 * `folder`. The writes are real. Node ignores the option `flush` for a text in UTF-8, so only
 * the flush itself shows that there was one.
 */
export function diskWritesOf(folder: string, write: () => void): string[] {
  const calls: string[] = [];
  const opened = new Map<number, string>();
  const nameOf = (file: fs.PathLike) => path.relative(folder, String(file));
  const { openSync, fsyncSync, renameSync } = fs;
  const spies = [
    vi.spyOn(fs, "openSync").mockImplementation((file, ...rest) => {
      const descriptor = openSync(file, ...rest);
      opened.set(descriptor, nameOf(file));
      return descriptor;
    }),
    vi.spyOn(fs, "fsyncSync").mockImplementation((descriptor) => {
      calls.push(`flush ${opened.get(descriptor)}`);
      fsyncSync(descriptor);
    }),
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      calls.push(`rename to ${nameOf(to)}`);
      renameSync(from, to);
    }),
  ];
  try {
    write();
  } finally {
    spies.forEach((spy) => spy.mockRestore());
  }
  return calls;
}
