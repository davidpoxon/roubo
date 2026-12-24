// The steering composer and the boundary panel, through the real control,
// ingest and stream path (SB-TC-039, SB-TC-040; SB-FR-016, SB-FR-017,
// SB-US-006).
//
// The server, the client and their stand-ins are in
// `client/src/test/live-delivery.tsx`.
import {
  BENCH_ID,
  declareLiveDelivery,
  event,
  live,
  operator,
  post,
  PROJECT_ID,
  quietRecord,
  readControls,
  renderTab,
  requestAnswered,
  snapshotShown,
} from "../../test/live-delivery";
import { OPERATOR } from "../../../../server/test/git-identity.js";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { DeliveryEvent } from "@roubo/shared/delivery-observation-contract";
import { issueDeliveryControl } from "../../../../server/services/delivery-control-outbox.js";
import { broadcastDeliveryFrame } from "../../../../server/services/sse.js";
import { openDecisionsView } from "../../test/delivery-views";
import { declareIntegrationTest } from "../../test/integration-test";

const NOTE = "Prefer React Aria Dialog over a custom modal.";
const READ_BACK = "Will use Dialog from React Aria for every new modal from C on.";

// The boundary event: B finishes and C starts. It reads nothing back.
function boundaryEvents(): DeliveryEvent[] {
  return [
    event("unit.changed", { status: "done" }, "B"),
    event("unit.changed", { status: "running" }, "C"),
  ];
}

// The session's read-back of a steering note.
function steeringReadBack(controlSeq: number): DeliveryEvent {
  return event("steering.added", {
    steering_id: `steering-read-back-${controlSeq}`,
    note: READ_BACK,
    unit_ids: [],
    control_seq: controlSeq,
  });
}

async function sendNote(text: string): Promise<void> {
  const user = userEvent.setup();
  await user.type(screen.getByRole("textbox", { name: "Steering note" }), text);
  await user.click(screen.getByRole("button", { name: "Send note" }));
}

const boundaryName = () => screen.getByTestId("boundary-name");

declareIntegrationTest();
// B runs, so the next boundary is B finishing.
declareLiveDelivery(quietRecord);

describe("Steering composer and boundary panel over the live path", () => {
  it("SB-TC-039 a steering note queues for the next boundary and is applied only after the read-back", async () => {
    renderTab();
    await snapshotShown();
    // The steering composer is in the decisions view (#1620).
    await openDecisionsView();
    expect(boundaryName()).toHaveTextContent("B finishes");

    // Step 1: the operator types a note and sends it.
    await sendNote(NOTE);
    await requestAnswered("POST", "steering", 202);
    const queued = await screen.findByTestId("steering-note-1", undefined, { timeout: 3000 });
    expect(within(screen.getByTestId("boundary-queue")).getByTestId("steering-note-1")).toBe(
      queued,
    );
    expect(queued).toHaveAttribute("data-state", "queued");
    expect(queued).toHaveTextContent(NOTE);
    expect(queued).toHaveTextContent("applies at the next boundary · B");
    expect(within(queued).queryByTestId("steering-note-read-back")).not.toBeInTheDocument();

    // The tooling reads the note: every unit after the boundary, with the
    // boundary kept on the body.
    const read = await readControls();
    expect(read.controls).toHaveLength(1);
    expect(read.controls[0]).toMatchObject({
      control_seq: 1,
      kind: "steering-note",
      body: { note: NOTE, unit_ids: [], applies_at: "B" },
    });

    // Step 2: the boundary passes with no read-back, and the note stays queued.
    await post(boundaryEvents());
    await waitFor(() => expect(boundaryName()).toHaveTextContent("C finishes"), {
      timeout: 3000,
    });
    const stillQueued = within(screen.getByTestId("boundary-queue")).getByTestId("steering-note-1");
    expect(stillQueued).toHaveAttribute("data-state", "queued");
    expect(screen.queryByTestId("steering-notes-settled")).not.toBeInTheDocument();

    // Step 3: the session reads the note back, and it shows applied with the
    // read-back text.
    await post([steeringReadBack(1)]);
    await waitFor(
      () =>
        expect(
          within(screen.getByTestId("steering-notes-settled")).getByTestId("steering-note-1"),
        ).toHaveAttribute("data-state", "applied"),
      { timeout: 3000 },
    );
    const applied = screen.getByTestId("steering-note-1");
    expect(applied).toHaveTextContent(NOTE);
    expect(within(applied).getByTestId("steering-note-read-back")).toHaveTextContent(
      `Read-back: ${READ_BACK}`,
    );
    expect(screen.getByTestId("boundary-queue-empty")).toBeInTheDocument();
    expect(live.bench.deliveryControlQueue?.[0]?.status).toBe("applied");
  });

  it("SB-TC-040 the panel names the next boundary with every queued note and role change, then the following boundary with an empty queue", async () => {
    renderTab();
    await snapshotShown();
    await openDecisionsView();

    // Step 1: a role change waits in the outbox, and the operator queues a note.
    const roleChange = issueDeliveryControl(live.bench, {
      deliveryId: quietRecord().delivery_id,
      kind: "role-change",
      targetId: "unit-coder",
      body: { tier: "balanced" },
      author: OPERATOR,
    });
    expect(roleChange.ok).toBe(true);
    broadcastDeliveryFrame(PROJECT_ID, BENCH_ID, quietRecord().last_event_seq, "controls");
    await sendNote(NOTE);

    await waitFor(
      () => {
        const queue = screen.getByTestId("boundary-queue");
        expect(within(queue).getByTestId("boundary-role-change-1")).toHaveTextContent(
          "unit-coder: balanced",
        );
        expect(within(queue).getByTestId("steering-note-2")).toHaveTextContent(NOTE);
      },
      { timeout: 3000 },
    );
    expect(boundaryName()).toHaveTextContent("B finishes");
    expect(within(screen.getByTestId("boundary-queue")).getAllByRole("listitem")).toHaveLength(2);

    // Step 2: the boundary event with the read-backs of both.
    await post([
      ...boundaryEvents(),
      steeringReadBack(2),
      event("delivery.planned", { roles: { "unit-coder": { tier: "balanced" } }, control_seq: 1 }),
    ]);
    await waitFor(
      () => {
        expect(boundaryName()).toHaveTextContent("C finishes");
        expect(screen.getByTestId("boundary-queue-empty")).toBeInTheDocument();
      },
      { timeout: 3000 },
    );
    expect(screen.queryByTestId("boundary-queue")).not.toBeInTheDocument();
    expect(screen.queryByTestId("boundary-role-change-1")).not.toBeInTheDocument();
  });
});

describe("POST /delivery/steering", () => {
  it("SB-TC-039 answers 202 with a steering-note control that passes the control contract", async () => {
    const res = await operator("POST", "steering", { text: NOTE, applies_at: "B" });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({
      kind: "steering-note",
      control_seq: 1,
      durability: "durable",
      status: "pending",
      body: { note: NOTE, unit_ids: [], applies_at: "B" },
      author: OPERATOR,
    });
    expect(live.bench.deliveryControlQueue).toHaveLength(1);
  });

  it.each([
    ["no text", { applies_at: "B" }, "text"],
    ["a blank text", { text: "   ", applies_at: "B" }, "text"],
    ["a text that is not a string", { text: 3, applies_at: "B" }, "text"],
    ["no boundary", { text: NOTE }, "applies_at"],
    ["an empty boundary", { text: NOTE, applies_at: "" }, "applies_at"],
  ])("SB-TC-039 refuses a note with %s and issues nothing", async (_label, body, field) => {
    const res = await operator("POST", "steering", body);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "INVALID_BODY", field });
    expect(live.bench.deliveryControlQueue ?? []).toHaveLength(0);
  });

  it("answers 404 for a bench that is not a Spec Bench", async () => {
    live.bench = { ...live.bench, variant: undefined };
    const res = await operator("POST", "steering", { text: NOTE, applies_at: "B" });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "NOT_SPEC_BENCH" });
  });
});
