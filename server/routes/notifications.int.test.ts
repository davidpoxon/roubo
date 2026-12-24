import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import router from "./notifications.js";
import { broadcast, getClientCount, SSE_RETRY_MS } from "../services/sse.js";
import { appWith } from "../test/app.js";
import { makeWaitFor } from "../test/waits.js";

const waitFor = makeWaitFor(() => `${getClientCount()} clients`);
const server = appWith("/", router).listen(0, "127.0.0.1");

afterEach(() => new Promise((resolve) => server.close(resolve)));

it("GET /stream sends each event to the client until the client leaves", async () => {
  const stream = new AbortController();
  const { port } = server.address() as AddressInfo;
  const res = await fetch(`http://127.0.0.1:${port}/stream`, { signal: stream.signal });
  expect(res.headers.get("content-type")).toBe("text/event-stream");
  expect(getClientCount()).toBe(1);

  const event = {
    type: "bench-status",
    projectId: "project-1",
    benchId: 1,
    status: "active",
  } as const;
  broadcast(event);
  const expected = `:ok\nretry: ${SSE_RETRY_MS}\n\ndata: ${JSON.stringify(event)}\n\n`;
  const decoder = new TextDecoder();
  let text = "";
  if (res.body === null) throw new Error("the stream has no body");
  const reader = res.body.getReader();
  while (text.length < expected.length) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  expect(text).toBe(expected);

  stream.abort();
  await waitFor(() => getClientCount() === 0);
});
