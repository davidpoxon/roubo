// Agent decisions on the decision pile and the review call, through the real
// ingest, control and stream path (SB-TC-080, SB-TC-081, SB-TC-083, SB-TC-097,
// SB-TC-103; SB-FR-033, SB-FR-034, SB-NFR-009, SB-US-014).
//
// The server, the client and their stand-ins are in
// `client/src/test/live-delivery.tsx`.
import {
  CASES,
  declareLiveDelivery,
  event,
  live,
  openStream,
  operator,
  OPERATOR,
  post,
  quietRecord,
  readControls,
  renderTab,
  snapshotShown,
  writePlan,
  writeRecord,
} from "../../test/live-delivery";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { BenchNotification } from "@roubo/shared";
import type { DeliveryEvent } from "@roubo/shared/delivery-observation-contract";
import { getNotifications } from "../../../../server/services/notification.js";
import { openCostView, openDecisionsView } from "../../test/delivery-views";
import { declareIntegrationTest } from "../../test/integration-test";

const OPTIONS = ["one file per unit", "one file per stack"];

// In auto mode, with no decision and nothing to review.
const autoRecord = (met: readonly string[] = []) =>
  quietRecord({ mode: { value: "auto", pending: null } }, met);

// The session decides a decision on its own, `index` seconds after 10:00.
function decided(id: string, index: number, rationale = `Rationale of ${id}.`): DeliveryEvent {
  return event(
    "decision.decided",
    {
      decision_id: id,
      question: `Which layout for ${id}?`,
      options: OPTIONS,
      default: OPTIONS[0],
      chosen: OPTIONS[1],
      rationale,
      affected_units: ["B", "C"],
      decided_at: new Date(Date.UTC(2026, 9, 16, 10, 0, index)).toISOString(),
    },
    "B",
  );
}

const ofDecisions = (list: BenchNotification[]) =>
  list.filter((n) => n.type === "delivery-decision");
const decisionNotifications = () => ofDecisions(getNotifications(live.bench));
const reviewCard = (id: string) => screen.queryByTestId(`review-card-${id}`);

declareIntegrationTest();
declareLiveDelivery(autoRecord);

describe("Agent decisions and the review call over the live path", () => {
  it("SB-TC-080 a decision.decided joins the pile as a card with its choice, rationale and affected units, and raises no notification", async () => {
    renderTab();
    await snapshotShown();

    // Step 1: the session decides D-1 with a choice, a rationale and two
    // affected units.
    await post([decided("D-1", 1, "The fixture files carry none.")]);
    await waitFor(() => expect(reviewCard("D-1")).toBeInTheDocument(), { timeout: 3000 });
    const card = reviewCard("D-1") as HTMLElement;
    expect(within(card).getByTestId("review-choice")).toHaveTextContent(`chose${OPTIONS[1]}`);
    expect(within(card).getByTestId("review-rationale")).toHaveTextContent(
      "The fixture files carry none.",
    );
    expect(within(card).getByTestId("review-origin")).toHaveTextContent("affects B, C");
    expect(decisionNotifications()).toEqual([]);

    // Step 2: a raised decision still raises its notification, as before.
    await post([
      event(
        "decision.raised",
        {
          decision_id: "D-9",
          question: "Which parser?",
          options: OPTIONS,
          default: OPTIONS[0],
        },
        "B",
      ),
    ]);
    expect(decisionNotifications().map((n) => n.dedupeKey)).toEqual(["D-9"]);
  });

  it("SB-TC-081 a review call raises one notification with a count and presents the cards oldest first", async () => {
    await post([decided("D-2", 2), decided("D-1", 1), decided("D-3", 3)]);
    const frames = await openStream();
    const notificationFrames = () => frames.filter((frame) => frame.type === "notifications");
    renderTab();
    await snapshotShown();
    // The review pile is in the decisions view (#1620).
    await openDecisionsView();
    await waitFor(() => expect(reviewCard("D-1")).toHaveAttribute("data-position", "top"), {
      timeout: 3000,
    });
    expect(decisionNotifications()).toEqual([]);

    // Step 1: the review call raises one notification whose text is a count.
    const opened = { trigger: "boundary", unreviewed: ["D-1", "D-2", "D-3"] };
    await post([event("review.opened", opened)]);
    const notifications = decisionNotifications();
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      dedupeKey: "review:demo-delivery-1:boundary:D-1",
      metadata: { review: true, count: 3 },
    });
    expect(JSON.stringify(notifications[0].metadata)).not.toMatch(/Which layout|Rationale/);
    await vi.waitFor(() => {
      const last = notificationFrames().at(-1)?.notifications as BenchNotification[];
      expect(ofDecisions(last)).toHaveLength(1);
    });
    await waitFor(
      () =>
        expect(
          within(reviewCard("D-1") as HTMLElement).getByTestId("review-badge"),
        ).toHaveTextContent("D-1 · to review"),
      { timeout: 3000 },
    );

    // Step 2: the same review call again raises no second notification. The server
    // sends the notifications of a post before its delivery frame, so once that
    // frame is here, no notification of the post is still to come.
    const framesBefore = notificationFrames().length;
    const repeated = event("review.opened", opened);
    await post([repeated]);
    await vi.waitFor(() =>
      expect(frames).toContainEqual(
        expect.objectContaining({ type: "delivery", seq: repeated.seq }),
      ),
    );
    expect(decisionNotifications()).toHaveLength(1);
    expect(notificationFrames()).toHaveLength(framesBefore);

    // Step 3: the session accepts D-1 on its own and posts its review.outcome;
    // D-1 leaves the pile and D-2 is the top card. The card offers Accept, and
    // nothing lands in the outbox until the operator presses it.
    expect(
      within(reviewCard("D-1") as HTMLElement).getByRole("button", { name: "Accept" }),
    ).toBeEnabled();
    await post([event("review.outcome", { decision_id: "D-1", status: "accepted" })]);
    await waitFor(() => expect(reviewCard("D-1")).not.toBeInTheDocument(), { timeout: 3000 });
    expect(reviewCard("D-2")).toHaveAttribute("data-position", "top");
    expect((await readControls()).controls).toEqual([]);
  });

  it("SB-TC-081 a review call that lists nothing, or a decision already reviewed, notifies for the cards on the pile", async () => {
    await post([decided("D-1", 1)]);
    // An empty list while D-1 waits: the fold reviews D-1, and so does the
    // notification.
    await post([event("review.opened", { trigger: "boundary", unreviewed: [] })]);
    expect(decisionNotifications()).toEqual([
      expect.objectContaining({
        dedupeKey: "review:demo-delivery-1:boundary:D-1",
        metadata: { review: true, count: 1 },
      }),
    ]);

    // D-1 is reviewed and D-2 waits; a list that still names D-1 counts one card
    // and keys on D-2, the card on the pile.
    await post([
      event("review.outcome", { decision_id: "D-1", status: "accepted" }),
      decided("D-2", 2),
    ]);
    await post([event("review.opened", { trigger: "gate", unreviewed: ["D-1", "D-2"] })]);
    const latest = decisionNotifications().find((n) => n.dedupeKey?.includes(":gate:"));
    expect(latest).toMatchObject({
      dedupeKey: "review:demo-delivery-1:gate:D-2",
      metadata: { review: true, count: 1 },
    });
  });

  it("SB-TC-083 session text renders as literal characters and stays out of the review notification", async () => {
    const pwned = window as unknown as { __sbPwned?: number };
    delete pwned.__sbPwned;
    const rationale =
      '<script>window.__sbPwned = 1</script><img src="x" onerror="window.__sbPwned = 2">';
    await post([
      decided("D-1", 1, rationale),
      decided("D-2", 2),
      event("review.opened", { trigger: "boundary", unreviewed: ["D-1", "D-2"] }),
    ]);
    renderTab();
    await snapshotShown();
    await openDecisionsView();

    // Step 1: the rationale shows as literal characters; nothing runs.
    await waitFor(() => expect(reviewCard("D-1")).toBeInTheDocument(), { timeout: 3000 });
    const card = reviewCard("D-1") as HTMLElement;
    expect(within(card).getByTestId("review-rationale").textContent).toBe(rationale);
    expect(document.body.querySelector("script, img, iframe")).toBeNull();

    // Step 2: the thread shows a reply with a script URL and Markdown link
    // syntax as literal characters, with no link.
    const user = userEvent.setup();
    await user.click(within(card).getByRole("button", { name: "Discuss" }));
    const reply =
      '<a href="javascript:window.__sbPwned = 3">open</a> [docs](javascript:window.__sbPwned=4)';
    await post([event("review.reply", { decision_id: "D-1", text: reply, in_reply_to: "1" })]);
    const thread = await screen.findByTestId("review-thread-D-1", {}, { timeout: 3000 });
    await waitFor(() => expect(thread).toHaveTextContent(reply), { timeout: 3000 });
    expect(thread.querySelector("a")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();

    // Step 3: the outcome's summary shows as literal characters.
    const summary = "<script>window.__sbPwned = 5</script>";
    await post([event("review.outcome", { decision_id: "D-1", status: "accepted", summary })]);
    const shown = await screen.findByTestId("review-summary-D-1", {}, { timeout: 3000 });
    expect(shown.textContent).toBe(summary);
    expect(document.body.querySelector("script, img, a")).toBeNull();
    expect(pwned.__sbPwned).toBeUndefined();
    // No image request reached the server or any other host.
    expect(
      vi.mocked(globalThis.fetch).mock.calls.some(([input]) => /\/x$/.test(String(input))),
    ).toBe(false);

    // Step 4: the review notification carries no text from the session.
    const notifications = decisionNotifications();
    expect(notifications).toHaveLength(1);
    const carried = JSON.stringify(notifications[0].metadata);
    for (const text of ["script", "javascript", "Which layout", "Rationale", "docs"]) {
      expect(carried).not.toContain(text);
    }
  });

  it("SB-TC-097 approval is refused with REVIEW_OPEN while a review is open, and accepted once it is done", async () => {
    // Approval also waits for every gating case (SB-FR-022), so this spec's
    // gating cases are all met.
    writePlan(CASES);
    writeRecord(autoRecord(CASES));
    await post([
      decided("D-1", 1),
      decided("D-2", 2),
      event("review.opened", { trigger: "gate", unreviewed: ["D-1", "D-2"] }),
    ]);
    renderTab();
    await snapshotShown();
    // The approval control is in the cost view (#1620).
    await openCostView();

    // Step 1: the approval control is unavailable and names the open review.
    const approve = await screen.findByRole("button", { name: "Approve" }, { timeout: 3000 });
    await waitFor(() => expect(approve).toBeDisabled(), { timeout: 3000 });
    expect(screen.getByTestId("delivery-approve-reason")).toHaveTextContent(
      "A review is open with 2 cards to review",
    );
    expect(approve).toHaveAttribute("aria-describedby", "delivery-approve-reason");

    // Step 2: an approval request is refused.
    const refused = await operator("POST", "approve", {});
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      code: "REVIEW_OPEN",
      unreviewed: ["D-1", "D-2"],
    });

    // Step 3: once both outcomes land, the approval is accepted.
    await post([
      event("review.outcome", { decision_id: "D-1", status: "accepted" }),
      event("review.outcome", { decision_id: "D-2", status: "accepted" }),
    ]);
    const accepted = await operator("POST", "approve", { reason: "All reviewed." });
    expect(accepted.status).toBe(202);
    expect(await accepted.json()).toMatchObject({
      kind: "approval",
      body: { reason: "All reviewed." },
      status: "pending",
      author: OPERATOR,
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled(), {
      timeout: 3000,
    });
    expect(screen.queryByTestId("delivery-approve-reason")).not.toBeInTheDocument();
  });

  it("accepts an agent decision as a review_accept control, and refuses an approval with a bad reason", async () => {
    await post([decided("D-1", 1)]);
    const accept = await operator("POST", "decisions/D-1/accept", {});
    expect(accept.status).toBe(202);
    expect((await readControls()).controls).toMatchObject([
      { kind: "review_accept", target_id: "D-1", status: "delivered" },
    ]);

    const badReason = await operator("POST", "approve", { reason: ["no"] });
    expect(badReason.status).toBe(400);
    expect(await badReason.json()).toMatchObject({ code: "INVALID_BODY", field: "reason" });
  });

  it("SB-TC-103 a pile of 100 agent decisions renders one body, raises a lower card on Enter and one review notification", async () => {
    const ids = Array.from({ length: 100 }, (_, index) => `D-${index + 1}`);
    // Step 1: 100 decisions, and no notification.
    await post(ids.map((id, index) => decided(id, index)));
    expect(decisionNotifications()).toEqual([]);
    renderTab();
    await snapshotShown();
    await openDecisionsView();
    await waitFor(() => expect(reviewCard("D-1")).toHaveAttribute("data-position", "top"), {
      timeout: 3000,
    });
    const pile = screen.getByRole("list", { name: "Review pile" });
    expect(within(pile).getAllByTestId("review-rationale")).toHaveLength(1);
    expect(pile.querySelectorAll('[data-position="lower"]')).toHaveLength(99);

    // Step 2: Enter on the last card's title bar raises it with its body.
    const user = userEvent.setup();
    (reviewCard("D-100") as HTMLElement).focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(reviewCard("D-100")).toHaveAttribute("data-position", "top"));
    expect(
      within(reviewCard("D-100") as HTMLElement).getByTestId("review-rationale"),
    ).toHaveTextContent("Rationale of D-100.");
    const raised = screen.getByRole("list", { name: "Review pile" });
    expect(within(raised).getAllByTestId("review-rationale")).toHaveLength(1);

    // Step 3: a review call for all 100 raises one notification with the count.
    await post([event("review.opened", { trigger: "boundary", unreviewed: ids })]);
    const notifications = decisionNotifications();
    expect(notifications).toHaveLength(1);
    expect(notifications[0].metadata).toEqual({ review: true, count: 100 });
  });
});
