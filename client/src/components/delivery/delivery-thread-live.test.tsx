// The discussion thread on a review card, through the real ingest, control and
// stream path (SB-TC-088, SB-TC-089, SB-TC-092; SB-FR-036, SB-US-014).
//
// The server, the client and their stand-ins are in
// `client/src/test/live-delivery.tsx`.
import {
  declareLiveDelivery,
  event,
  live,
  operator,
  post,
  quietRecord,
  readControls,
  readSnapshot,
  renderTab,
  restartServer,
  savedQueue,
  writeRecord,
} from "../../test/live-delivery";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { DeliveryRecord } from "@roubo/shared/delivery-observation-contract";
import { agentDecision } from "../../../../shared/test/delivery";
import { openDecisionsView } from "../../test/delivery-views";
import { declareIntegrationTest } from "../../test/integration-test";
import {
  REVIEW_THREAD_NO_SESSION,
  REVIEW_THREAD_UNAVAILABLE,
  REVIEW_THREAD_WAITING,
} from "./ReviewPile";

// In auto mode, with the agent decisions D-1 (the older) and D-2.
function autoRecord(review: DeliveryRecord["review"]): DeliveryRecord {
  const decisions = ["D-1", "D-2"].map((id, index) => {
    const at = `2026-10-16T10:00:0${index + 1}Z`;
    return agentDecision(id, { raised_at: at, decided_at: at });
  });
  return quietRecord({ mode: { value: "auto", pending: null }, review, decisions });
}

const OPEN_REVIEW: DeliveryRecord["review"] = {
  status: "open",
  trigger: "boundary",
  unreviewed: ["D-1", "D-2"],
};
const NO_REVIEW: DeliveryRecord["review"] = { status: "none", unreviewed: [] };

// What the server answered to each message that the client sent.
const threadReplies = () =>
  live.requests
    .filter(({ path }) => path.endsWith("/thread"))
    .map(({ status, reply }) => ({ status, reply: reply as Record<string, unknown> }));

async function topCard(id: string): Promise<HTMLElement> {
  await waitFor(
    () => expect(screen.getByTestId(`review-card-${id}`)).toHaveAttribute("data-position", "top"),
    { timeout: 3000 },
  );
  return screen.getByTestId(`review-card-${id}`);
}

declareIntegrationTest();
declareLiveDelivery(() => autoRecord(OPEN_REVIEW), { deliverySessionId: "main-session-1" });

describe("The discussion thread on a review card over the live path", () => {
  it("SB-TC-088 a discussion runs on the card, and only the summary stays after the outcome", async () => {
    renderTab();
    const user = userEvent.setup();
    // The review pile is in the decisions view (#1620).
    await openDecisionsView(user);
    const card = await topCard("D-1");

    // Step 1: open the thread on D-1 and send a message.
    await user.click(within(card).getByRole("button", { name: "Discuss" }));
    const question = "Why one file per stack?";
    await user.type(within(card).getByLabelText("Ask about this decision"), question);
    await user.click(within(card).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(threadReplies()).toHaveLength(1), { timeout: 3000 });
    const [sent] = threadReplies();
    expect(sent.status).toBe(202);
    expect(sent.reply).toMatchObject({
      kind: "thread_message",
      target_id: "D-1",
      body: { text: question },
      durability: "volatile",
      status: "queued",
    });
    const controlSeq = sent.reply.control_seq as number;
    const thread = await screen.findByTestId("review-thread-D-1");
    const message = await within(thread).findByTestId(
      `review-thread-control-${controlSeq}`,
      {},
      { timeout: 3000 },
    );
    expect(message).toHaveTextContent(question);
    expect(message).toHaveAttribute("data-from", "operator");
    expect(within(message).getByTestId("review-thread-author")).toHaveTextContent("you");
    const time = within(message).getByTestId("review-thread-time");
    expect(time).toHaveAttribute("datetime", sent.reply.issued_at as string);
    expect(time.textContent).not.toBe("");
    expect(within(thread).getByTestId("review-thread-waiting")).toHaveTextContent(
      REVIEW_THREAD_WAITING,
    );

    // Step 2: the fake tooling reads the message with the decision id.
    const read = await readControls();
    expect(read.controls).toMatchObject([
      {
        control_seq: controlSeq,
        kind: "thread_message",
        target_id: "D-1",
        body: { text: question },
      },
    ]);
    // A second read serves it no more, and the card keeps the question.
    expect((await readControls()).controls).toEqual([]);
    expect((await readSnapshot()).controls).toMatchObject([
      { control_seq: controlSeq, kind: "thread_message", status: "delivered" },
    ]);

    // Step 3: the session's reply names the message's sequence number and
    // shows within 2 seconds on the inset ground; the waiting line goes.
    const answer = "The cache is read once per stack, so one file per stack is fewer reads.";
    const start = Date.now();
    await post([
      event("review.reply", { decision_id: "D-1", text: answer, in_reply_to: String(controlSeq) }),
    ]);
    await waitFor(() => expect(screen.getByTestId("review-thread-D-1")).toHaveTextContent(answer), {
      timeout: 2000,
    });
    expect(Date.now() - start).toBeLessThan(2000);
    const shownThread = screen.getByTestId("review-thread-D-1");
    const reply = within(shownThread)
      .getAllByRole("listitem")
      .find((item) => item.getAttribute("data-from") === "session");
    expect(reply).toHaveTextContent(answer);
    expect(reply).toHaveClass("bg-bg-base");
    expect(within(shownThread).queryByTestId("review-thread-waiting")).toBeNull();
    // The question stays above its answer.
    expect(
      within(shownThread)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([expect.stringContaining(question), expect.stringContaining(answer)]);

    // Step 4: accept D-1, and the session's outcome carries a summary.
    await user.click(
      within(screen.getByTestId("review-card-D-1")).getByRole("button", { name: "Accept" }),
    );
    await waitFor(
      () => expect(screen.getByTestId("review-card-D-1")).toHaveTextContent("accept queued"),
      { timeout: 3000 },
    );
    const summary = "The operator asked why one file per stack; the session kept it.";
    await post([event("review.outcome", { decision_id: "D-1", status: "accepted", summary })]);
    const shown = await screen.findByTestId("review-summary-D-1", {}, { timeout: 3000 });
    expect(shown.textContent).toBe(summary);
    await waitFor(() => expect(screen.queryByTestId("review-card-D-1")).toBeNull(), {
      timeout: 3000,
    });
    expect(screen.queryByText(question)).toBeNull();
    expect(screen.queryByText(answer)).toBeNull();
    // The server holds no message of D-1's thread any more.
    expect(
      (await readSnapshot()).controls.filter((control) => control.kind === "thread_message"),
    ).toEqual([]);
  });

  it("SB-TC-089 the thread is unavailable outside a review and with no live session", async () => {
    writeRecord(autoRecord(NO_REVIEW));
    renderTab();
    const user = userEvent.setup();
    await openDecisionsView(user);

    // Step 1: with no review open, a message is refused and the card says why.
    const noReview = await operator("POST", "decisions/D-1/thread", { text: "Why?" });
    expect(noReview.status).toBe(409);
    expect(await noReview.json()).toMatchObject({
      code: "THREAD_UNAVAILABLE",
      reason: "no_review",
    });
    const card = await topCard("D-1");
    expect(within(card).getByTestId("review-thread-unavailable")).toHaveTextContent(
      REVIEW_THREAD_UNAVAILABLE,
    );
    expect(within(card).getByRole("button", { name: "Discuss" })).toBeDisabled();

    // Step 2: a review opens, the main session stops, and a message is
    // refused for no live session; the composer on the card is disabled.
    await post([event("review.opened", { trigger: "boundary", unreviewed: ["D-1", "D-2"] })]);
    live.sessionStatus = "exited";
    const noSession = await operator("POST", "decisions/D-1/thread", { text: "Why?" });
    expect(noSession.status).toBe(409);
    expect(await noSession.json()).toMatchObject({
      code: "THREAD_UNAVAILABLE",
      reason: "no_session",
    });
    await waitFor(
      () =>
        expect(
          within(screen.getByTestId("review-card-D-1")).getByRole("button", { name: "Discuss" }),
        ).toBeEnabled(),
      { timeout: 3000 },
    );
    await user.click(
      within(screen.getByTestId("review-card-D-1")).getByRole("button", { name: "Discuss" }),
    );
    // The card can still read the session as live, from before it stopped.
    // Then a send is refused, and the card reads the session again. A card
    // that already reads the session as stopped sends nothing.
    const field = within(screen.getByTestId("review-card-D-1")).getByLabelText(
      "Ask about this decision",
    );
    const repliesBefore = threadReplies().length;
    const stillLive = !(field as HTMLTextAreaElement).disabled;
    if (stillLive) {
      await user.type(field, "Why?");
      await user.click(screen.getByRole("button", { name: "Send" }));
    }
    const refusal = { status: 409, reply: expect.objectContaining({ reason: "no_session" }) };
    const refusals = stillLive ? [refusal] : [];
    await waitFor(() => expect(threadReplies().slice(repliesBefore)).toEqual(refusals), {
      timeout: 3000,
    });
    await waitFor(
      () =>
        expect(screen.getByTestId("review-thread-composer")).toHaveAttribute(
          "data-disabled",
          "true",
        ),
      { timeout: 3000 },
    );
    expect(
      within(screen.getByTestId("review-card-D-1")).getByLabelText("Ask about this decision"),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(screen.getByTestId("review-thread-notice")).toHaveTextContent(REVIEW_THREAD_NO_SESSION);

    // Step 3: the session runs again, and an empty text is refused.
    live.sessionStatus = "live";
    for (const text of ["", "   ", undefined]) {
      const empty = await operator("POST", "decisions/D-1/thread", { text });
      expect(empty.status).toBe(400);
      expect(await empty.json()).toMatchObject({ code: "INVALID_TEXT", field: "text" });
    }
    // Nothing reached the outbox.
    expect((await readControls()).controls).toEqual([]);
  });

  it("SB-TC-092 a restart during a review keeps durable controls and drops unread thread messages", async () => {
    // Step 1: a thread message on D-1 and an accept of D-2, then a restart
    // before the tooling reads.
    const message = await operator("POST", "decisions/D-1/thread", { text: "Why one per stack?" });
    expect(message.status).toBe(202);
    const accept = await operator("POST", "decisions/D-2/accept", {});
    expect(accept.status).toBe(202);
    // The thread message was never written to state.json; the accept was.
    expect(savedQueue().map((control) => [control.kind, control.target_id])).toEqual([
      ["review_accept", "D-2"],
    ]);
    restartServer();

    expect((await readSnapshot()).controls).toMatchObject([
      { kind: "review_accept", target_id: "D-2", status: "pending" },
    ]);
    renderTab();
    const user = userEvent.setup();
    await openDecisionsView(user);
    const card = await topCard("D-1");
    await user.click(within(card).getByRole("button", { name: "Discuss" }));
    const thread = screen.getByTestId("review-thread-D-1");
    expect(thread).toHaveTextContent("No messages on this decision yet");
    expect(within(thread).queryByTestId("review-thread-waiting")).toBeNull();
    expect(within(thread).queryByText("Why one per stack?")).toBeNull();
    // The tooling's read after the restart serves the accept only.
    expect((await readControls()).controls).toMatchObject([
      { kind: "review_accept", target_id: "D-2" },
    ]);

    // Step 2: a reply for D-1 after the restart shows without its question.
    const answer = "One file per stack keeps the reads down.";
    await post([event("review.reply", { decision_id: "D-1", text: answer, in_reply_to: "1" })]);
    await waitFor(() => expect(screen.getByTestId("review-thread-D-1")).toHaveTextContent(answer), {
      timeout: 3000,
    });
    const items = within(screen.getByTestId("review-thread-D-1")).getAllByRole("listitem");
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveAttribute("data-from", "session");
    expect(screen.queryByText("Why one per stack?")).toBeNull();
    expect(screen.queryByTestId("review-thread-waiting")).toBeNull();
  });
});
