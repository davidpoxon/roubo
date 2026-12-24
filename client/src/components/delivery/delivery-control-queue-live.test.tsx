// The durable control queue on the bench record, through the real control,
// read and record-load path (SB-TC-090, SB-TC-091; SB-FR-037, SB-NFR-011,
// SB-US-014).
//
// A server restart drops what the server keeps in memory and builds the bench
// again from the last write of the state file, as the bench manager restores it
// at boot.
//
// The server, the client and their stand-ins are in
// `client/src/test/live-delivery.tsx`.
import {
  declareLiveDelivery,
  DELIVERY,
  live,
  operator,
  quietRecord,
  readControls,
  renderTab,
  restartServer,
  savedQueue,
  writeRecord,
} from "../../test/live-delivery";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeliveryRecord } from "@roubo/shared/delivery-observation-contract";
import * as stateService from "../../../../server/services/state.js";
import { agentDecision } from "../../../../shared/test/delivery";
import { openDecisionsView } from "../../test/delivery-views";
import { declareIntegrationTest } from "../../test/integration-test";

const [KEPT] = agentDecision("D-1").options;
const DECISIONS = ["D-1", "D-2", "D-3", "D-4"];

// In auto mode and wound down, so no session runs, with the agent decisions D-1
// to D-4 waiting for a review, but those that are accepted.
function windDownRecord(accepted: string[] = []): DeliveryRecord {
  const record = quietRecord();
  const unreviewed = DECISIONS.filter((id) => !accepted.includes(id));
  return {
    ...record,
    mode: { value: "auto", pending: null },
    review: { status: "pending", unreviewed },
    decisions: DECISIONS.map((id, index) => {
      const at = `2026-10-16T10:00:0${index + 1}Z`;
      const status = accepted.includes(id) ? "accepted" : "unreviewed";
      return agentDecision(id, { raised_at: at, decided_at: at, review: { status } });
    }),
    lifecycle: { ...record.lifecycle, state: "wound-down" },
  };
}

function restart(): void {
  cleanup();
  const saved = vi.mocked(stateService.updateBench).mock.calls.at(-1)?.[0];
  live.bench = {
    ...live.bench,
    deliveryControlQueue: saved?.deliveryControlQueue,
    deliveryControlSeq: saved?.deliveryControlSeq,
  };
  restartServer();
}

const reviewRequests = () =>
  live.requests.filter(({ path }) => /\/decisions\/D-\d+\/(accept|overturn)$/.test(path));

const reviewed = (count: number) =>
  waitFor(() => expect(reviewRequests()).toHaveLength(count), { timeout: 3000 });

async function card(id: string): Promise<HTMLElement> {
  return screen.findByTestId(`review-card-${id}`, {}, { timeout: 3000 });
}

// Raises a card to the top of the pile, and returns it.
async function raise(user: ReturnType<typeof userEvent.setup>, id: string): Promise<HTMLElement> {
  const found = await card(id);
  if (found.getAttribute("data-position") !== "top") await user.click(found);
  await waitFor(
    () => expect(screen.getByTestId(`review-card-${id}`)).toHaveAttribute("data-position", "top"),
    { timeout: 3000 },
  );
  return screen.getByTestId(`review-card-${id}`);
}

// Every card of the three shows its queued badge, and on top its line names
// the resume.
async function expectQueuedBadges(
  user: ReturnType<typeof userEvent.setup>,
  actions: Array<[string, string]>,
): Promise<void> {
  for (const [id, action] of actions) {
    const top = await raise(user, id);
    expect(within(top).getByTestId("review-badge")).toHaveTextContent(`${id} · queued`);
    await waitFor(() =>
      expect(
        within(screen.getByTestId(`review-card-${id}`)).getByTestId("review-queued"),
      ).toHaveTextContent(`${action} queued · on resume`),
    );
  }
}

declareIntegrationTest();
declareLiveDelivery(windDownRecord, { deliverySessionId: "main-session-1" });
beforeEach(() => {
  live.sessionStatus = "exited";
});

describe("The durable control queue on the bench record over the live path", () => {
  it("SB-TC-090 queued review actions survive a server restart and arrive in order at resume", async () => {
    renderTab();
    const user = userEvent.setup();
    // The review pile is in the decisions view (#1620).
    await openDecisionsView(user);

    // Step 1: accept D-1, overturn D-2 and accept D-3 from the bench.
    let top = await raise(user, "D-1");
    await user.click(within(top).getByRole("button", { name: "Accept" }));
    await reviewed(1);
    top = await raise(user, "D-2");
    await user.click(
      within(within(top).getByRole("group", { name: "Overturn D-2 with" })).getByRole("button", {
        name: `Overturn: ${KEPT}`,
      }),
    );
    await reviewed(2);
    top = await raise(user, "D-3");
    await user.click(within(top).getByRole("button", { name: "Accept" }));
    await reviewed(3);
    expect(reviewRequests().map(({ path, status }) => [path, status])).toEqual([
      [`${DELIVERY}/decisions/D-1/accept`, 202],
      [`${DELIVERY}/decisions/D-2/overturn`, 202],
      [`${DELIVERY}/decisions/D-3/accept`, 202],
    ]);
    // The outbox wrote each one to state.json before it answered.
    const issued = savedQueue();
    expect(issued.map((control) => [control.kind, control.target_id, control.status])).toEqual([
      ["review_accept", "D-1", "pending"],
      ["overturn", "D-2", "pending"],
      ["review_accept", "D-3", "pending"],
    ]);
    await expectQueuedBadges(user, [
      ["D-1", "accept"],
      ["D-2", "overturn"],
      ["D-3", "accept"],
    ]);
    const seqsBefore = issued.map((control) => control.control_seq);

    // Step 2: restart the server and reload the bench.
    restart();
    renderTab();
    await openDecisionsView(user);
    await expectQueuedBadges(user, [
      ["D-1", "accept"],
      ["D-2", "overturn"],
      ["D-3", "accept"],
    ]);
    expect(live.bench.deliveryControlQueue?.map((c) => [c.kind, c.target_id])).toEqual([
      ["review_accept", "D-1"],
      ["overturn", "D-2"],
      ["review_accept", "D-3"],
    ]);

    // Step 3: the fake tooling reads with after=0: the three in issue order,
    // each sequence number above the one before.
    const read = await readControls(0);
    expect(read.controls.map((c) => [c.kind, c.target_id])).toEqual([
      ["review_accept", "D-1"],
      ["overturn", "D-2"],
      ["review_accept", "D-3"],
    ]);
    const seqs = read.controls.map((c) => c.control_seq as number);
    expect(seqs).toEqual(seqsBefore);
    for (let i = 1; i < seqs.length; i += 1) expect(seqs[i]).toBeGreaterThan(seqs[i - 1]);

    // Step 4: one more control takes a seq above every one before the restart.
    const res = await operator("POST", "decisions/D-4/accept");
    expect(res.status).toBe(202);
    const next = (await res.json()) as { control_seq: number };
    expect(next.control_seq).toBeGreaterThan(Math.max(...seqsBefore));
  });

  it("SB-TC-091 a queued control is cleared only when the record shows its effect", async () => {
    const accept = await operator("POST", "decisions/D-1/accept");
    expect(accept.status).toBe(202);
    const seq = ((await accept.json()) as { control_seq: number }).control_seq;

    // Step 1: the tooling reads the accept, then the server restarts with no
    // outcome event: the accept is still queued.
    expect((await readControls()).controls).toMatchObject([
      { control_seq: seq, kind: "review_accept", target_id: "D-1", status: "delivered" },
    ]);
    restart();
    renderTab();
    await card("D-1");
    expect(live.bench.deliveryControlQueue).toMatchObject([
      { control_seq: seq, kind: "review_accept", target_id: "D-1", status: "delivered" },
    ]);

    // Step 2: a second read with after=0 returns the accept again.
    expect((await readControls(0)).controls).toMatchObject([
      { control_seq: seq, kind: "review_accept", target_id: "D-1" },
    ]);

    // Step 3: the tooling rewrites the record with D-1 accepted; the bench
    // reloads.
    cleanup();
    writeRecord({ ...windDownRecord(["D-1"]), updated_at: "2026-10-16T11:00:00Z" });
    renderTab();
    await card("D-2");
    await waitFor(() => expect(screen.queryByTestId("review-card-D-1")).toBeNull(), {
      timeout: 3000,
    });
    expect(live.bench.deliveryControlQueue).toEqual([]);
    expect(savedQueue()).toEqual([]);
    expect((await readControls(0)).controls).toEqual([]);
  });
});
