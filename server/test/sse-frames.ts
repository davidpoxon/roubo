// What the server streams to a client, for a test that does not open the stream.
import type { Response } from "express";
import { afterEach, beforeEach } from "vitest";
import { _resetClientsForTest, addClient } from "../services/sse.js";

/** Give each test of the file one client, and answer the list that each frame goes to. */
export function useStreamedFrames(): Record<string, unknown>[] {
  const frames: Record<string, unknown>[] = [];
  beforeEach(() => {
    frames.length = 0;
    _resetClientsForTest();
    addClient({
      setHeader() {},
      flushHeaders() {},
      on() {},
      write(chunk: string) {
        const match = /^data: (.*)\n\n$/s.exec(chunk);
        if (match) frames.push(JSON.parse(match[1]));
        return true;
      },
    } as unknown as Response);
  });
  afterEach(_resetClientsForTest);
  return frames;
}
