// The burn meter moves with a posted cost row, through the real ingest and
// stream path (SB-TC-046, SB-FR-018, SB-US-007).
//
// The server, the client and their stand-ins are in
// `client/src/test/live-delivery.tsx`.
import {
  BENCH_ID,
  declareLiveDelivery,
  event,
  post,
  PROJECT_ID,
  quietRecord,
  renderLive,
  streamsOpen,
} from "../../test/live-delivery";
import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useDelivery } from "../../hooks/useDelivery";
import { declareIntegrationTest } from "../../test/integration-test";
import DeliveryBurn from "./DeliveryBurn";

// The case allows 2 seconds from the post to the meter and both breakdowns.
const UPDATE_WITHIN_MS = 2_000;

// What the posted cost row brings the burn to: B's run cost, and the coder's
// spend, which takes the delivery from 0.42 to 1.22 of a 5.00 budget.
const B_COST_USD = 0.8;
const CODER_SPEND_USD = 0.92;
const SPENT_USD = 1.22;

function LiveBurn() {
  const delivery = useDelivery(PROJECT_ID, BENCH_ID);
  return delivery.isSuccess ? <DeliveryBurn snapshot={delivery.data} /> : null;
}

declareIntegrationTest();
declareLiveDelivery(() => {
  const by_role = { main: 0.3, "unit-coder": 0.12 };
  return quietRecord({ budget: { ...quietRecord().budget, by_role } });
});

describe("Burn meter over the live event path", () => {
  it("SB-TC-046 updates the burn meter and both breakdowns within 2 seconds of a posted budget.changed", async () => {
    renderLive(<LiveBurn />);

    // Step 1: the view shows the spend and the soft budget from the record,
    // the cost per unit and the cost per role.
    const spent = () => screen.getByTestId("delivery-stat-spent");
    await waitFor(() => expect(spent()).toHaveTextContent("0.42"), { timeout: 3000 });
    expect(spent()).toHaveTextContent("of 5.00 soft budget");
    expect(screen.getByTestId("delivery-burn-unit-A")).toHaveTextContent("0.42");
    expect(screen.queryByTestId("delivery-burn-unit-B")).not.toBeInTheDocument();
    expect(screen.getByTestId("delivery-burn-role-main")).toHaveTextContent("0.30");
    expect(screen.getByTestId("delivery-burn-role-unit-coder")).toHaveTextContent("0.12");
    // The client's stream is connected before the tooling posts.
    await streamsOpen();

    // Step 2: the tooling posts a cost row with the token: B's cost on its
    // unit, and the budget.changed that carries the new spend and the coder's.
    const events = [
      event("unit.changed", { cost_usd: B_COST_USD }, "B"),
      event("budget.changed", {
        spent_usd: SPENT_USD,
        by_role: { "unit-coder": CODER_SPEND_USD },
      }),
    ];
    const postedAt = performance.now();
    expect(await post(events)).toBe(events[1].seq);

    await waitFor(
      () => {
        expect(spent()).toHaveTextContent(SPENT_USD.toFixed(2));
        expect(screen.getByTestId("delivery-burn-unit-B")).toHaveTextContent(B_COST_USD.toFixed(2));
        expect(screen.getByTestId("delivery-burn-role-unit-coder")).toHaveTextContent(
          CODER_SPEND_USD.toFixed(2),
        );
      },
      { timeout: UPDATE_WITHIN_MS, interval: 10 },
    );
    const elapsed = performance.now() - postedAt;
    expect(elapsed).toBeLessThan(UPDATE_WITHIN_MS);

    expect(spent()).toHaveTextContent("of 5.00 soft budget");
    expect(screen.getByTestId("delivery-burn-unit-A")).toHaveTextContent("0.42");
    expect(screen.getByTestId("delivery-burn-role-main")).toHaveTextContent("0.30");
  });
});
