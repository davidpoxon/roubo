import { expect, vi } from "vitest";
import type { BenchNotification } from "@roubo/shared";
import { getClientCount } from "../services/sse.js";

export interface NotificationsFrame {
  type: string;
  projectId: string;
  benchId: number;
  notifications: BenchNotification[];
}

/**
 * Open the notification stream that the client reads, and give the list that
 * each `notifications` frame goes to. The stream ends with `signal`.
 */
export async function openNotificationsStream(
  origin: string,
  signal: AbortSignal,
): Promise<NotificationsFrame[]> {
  const frames: NotificationsFrame[] = [];
  const res = await fetch(`${origin}/api/notifications/stream`, {
    headers: { Accept: "text/event-stream" },
    signal,
  });
  if (res.body === null) throw new Error("the stream answered no body");
  void collect(res.body, frames).catch(() => {
    // The stream is aborted when the test ends.
  });
  await vi.waitFor(() => expect(getClientCount()).toBe(1), { timeout: 3000 });
  return frames;
}

async function collect(body: ReadableStream<Uint8Array>, frames: NotificationsFrame[]) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";
    for (const line of blocks.flatMap((block) => block.split("\n"))) {
      if (!line.startsWith("data:")) continue;
      const frame = JSON.parse(line.slice(5).trimStart()) as NotificationsFrame;
      if (frame.type === "notifications") frames.push(frame);
    }
  }
}
