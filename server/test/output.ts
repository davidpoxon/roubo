// What the code under test writes, for a test that a value is in no log.
import { vi } from "vitest";

export interface CapturedOutput {
  console: string[];
  stdout: string[];
  stderr: string[];
}

function textOf(arg: unknown): string {
  if (typeof arg === "string") return arg;
  if (arg instanceof Uint8Array) return Buffer.from(arg).toString("utf-8");
  try {
    return JSON.stringify(arg) ?? String(arg);
  } catch {
    return String(arg);
  }
}

const lineOf = (args: unknown[]): string => args.map(textOf).join(" ");

/** Run `action`, and give all that it wrote to the console and the two streams. */
export async function captureOutput(action: () => Promise<void> | void): Promise<CapturedOutput> {
  const captured: CapturedOutput = { console: [], stdout: [], stderr: [] };
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      captured.console.push(lineOf(args));
    }),
  );
  const restores = (["stdout", "stderr"] as const).map((name) => {
    const stream = process[name];
    const write = stream.write.bind(stream) as (...args: unknown[]) => boolean;
    const spy = vi.spyOn(stream, "write").mockImplementation(((...args: unknown[]) => {
      captured[name].push(textOf(args[0]));
      return write(...args);
    }) as typeof stream.write);
    return () => spy.mockRestore();
  });
  try {
    await action();
  } finally {
    for (const spy of spies) spy.mockRestore();
    for (const restore of restores) restore();
  }
  return captured;
}

/** Each thing that was written, in one list. */
export function allOutput(captured: CapturedOutput): string[] {
  return [...captured.console, ...captured.stdout, ...captured.stderr];
}

/** Mock the console, and give the list that each line of it goes to. */
export function consoleLines(): string[] {
  const lines: string[] = [];
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
  }
  return lines;
}

/** The log that the host gives to a plugin, and the list that each entry goes to. */
export function makePluginLog() {
  const logCalls: Array<["info" | "warn" | "error", string]> = [];
  const log = (level: "info" | "warn" | "error", text: string) => {
    logCalls.push([level, text]);
  };
  return { log, logCalls };
}
