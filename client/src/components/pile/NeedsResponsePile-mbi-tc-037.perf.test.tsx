/// <reference types="node" />
// The client tsconfig has no Node types, and this file reads `process.env`.
/**
 * MBI-TC-037: a new card appears within 200 ms of its notification, at p95 of 20 samples.
 *
 * The clock runs from the frame of the notification stream in the window to the first frame
 * that has the card: the real stream hook, the caches, the selector and the pile. The first
 * card brings the live bench with xterm, so it is the slow one, and it and a card that comes
 * under it have their own samples. The answers of the server come after the card, which does
 * not wait for them.
 *
 * jsdom has no server and paints nothing. So the numbers hold neither the way from the hook to
 * the frame nor the time of the paint.
 *
 * The budget is behind RUN_PERF_HARNESS=1 (`npm run test:perf`), as in each harness here.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import type { Bench } from "@roubo/shared";
import { p95 } from "../../../../shared/test/stats.js";
import { useNotificationStream } from "../../hooks/useNotificationStream";
import { server } from "../../test/fake-server";
import { givePileServer, renderPile, wait, waitingBench } from "../../test/pile";
import NeedsResponsePile from "./NeedsResponsePile";

const RUN = process.env.RUN_PERF_HARNESS === "1";
const BUDGET_MS = 200;
const SAMPLES = 20;
const WARMUPS = 5;
// A sample ends at the look that finds the card, so the looks are close together.
const SOON = { interval: 2, timeout: 5_000 };

let sendFrame: (frame: object) => void;
beforeEach(() => {
  givePileServer();
  vi.stubGlobal(
    "EventSource",
    class {
      onmessage?: (event: { data: string }) => void;
      constructor() {
        sendFrame = (frame) => this.onmessage?.({ data: JSON.stringify(frame) });
      }
      close() {}
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

function Page() {
  useNotificationStream();
  return (
    <NeedsResponsePile>
      <h2>The dashboard</h2>
    </NeedsResponsePile>
  );
}

const cards = () => document.querySelectorAll("li").length;
it.runIf(RUN)(
  "MBI-TC-037 shows a new card within 200 ms of its notification at p95",
  async () => {
    let benches: Bench[] = [waitingBench("web", 1), waitingBench("api", 2)];
    await renderPile(<Page />, ...benches);
    server.answer("GET /benches", () => benches);
    server.answer("GET /projects/:projectId/benches/:benchId", ({ path }) => {
      const id = Number(path.split("/").at(-1));
      return benches.find((bench) => bench.id === id) as Bench;
    });

    /** Give a bench these waits, and tell how long it took until `count` cards show. */
    const notify = async (id: number, waits: Bench["notifications"], count: number) => {
      benches = benches.map((b) => (b.id === id ? { ...b, notifications: waits } : b));
      const { projectId } = benches.find((b) => b.id === id) as Bench;
      let started = 0;
      let shown = 0;
      await waitFor(() => {
        if (started === 0) {
          started = performance.now();
          sendFrame({ type: "notifications", projectId, benchId: id, notifications: waits });
        }
        expect(cards()).toBe(count);
        shown ||= performance.now();
      }, SOON);
      return shown - started;
    };

    const samples = { "first card": [] as number[], "card under it": [] as number[] };
    for (let i = 0; i < WARMUPS + SAMPLES; i++) {
      const first = await notify(1, [wait("a", 1, "hook")], 1);
      await screen.findByRole("tab", { name: /^Shell a/, selected: true });
      const second = await notify(2, [wait("b", 0, "hook")], 2);
      await notify(2, [], 1);
      await notify(1, [], 0);
      if (i < WARMUPS) continue;
      samples["first card"].push(first);
      samples["card under it"].push(second);
    }

    for (const [surface, times] of Object.entries(samples)) {
      const evidence = { kind: "perf-evidence", tc: "MBI-TC-037", surface, samples: SAMPLES };
      process.stdout.write(
        `${JSON.stringify({ ...evidence, p95Ms: p95(times), budgetMs: BUDGET_MS })}\n`,
      );
      expect(times).toHaveLength(SAMPLES);
      expect(p95(times)).toBeLessThanOrEqual(BUDGET_MS);
    }
  },
  120_000,
);
