// A GitHub failure in the cross-check, from the route to the rail (SB-TC-075;
// SB-FR-028, SB-FR-030, SB-US-010).
//
// The sources of the cross-check are stand-ins: git is a fixed observation, and
// GitHub is a fetch that answers or fails on the test's say. A refresh runs
// because the test posts a unit.boundary event, as the delivery session does.
// The client reads the cross-check again on a 5-second interval; the test asks
// its query client for that read at once instead.
//
// The server, the client and their stand-ins are in
// `client/src/test/live-delivery.tsx`.
import {
  BENCH_ID,
  declareLiveDelivery,
  event,
  post,
  PROJECT_ID,
  readDelivery,
  renderTab,
  specFolder,
} from "../../test/live-delivery";
import type { QueryClient } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import type { DeliveryRecord } from "@roubo/shared/delivery-observation-contract";
import {
  setDeliveryCrossCheckDeps,
  whenDeliveryCrossCheckIdle,
} from "../../../../server/services/delivery-cross-check-loader.js";
import {
  crossCheckRecord,
  gitAnswer,
  githubAnswer,
  writeCrossCheckSpec,
  type CrossCheckSpec,
} from "../../../../server/test/delivery-crosscheck-fixture.js";
import { deliveryRecord } from "../../../../shared/test/delivery";
import { deliveryCrossCheckQueryKey } from "../../hooks/useDeliveryCrossCheck";
import { declareIntegrationTest } from "../../test/integration-test";

// The gates after B and after C are pending, and no case has a result yet, so
// the record and the results agree.
const SPEC: CrossCheckSpec = {
  gates: [
    { id: "gate-after-b", after: ["B"], status: "pending", cases: ["FX-TC-001", "FX-TC-002"] },
    { id: "gate-after-c", after: ["C"], status: "pending", cases: ["FX-TC-003"] },
  ],
  caseResults: {},
  record: { delivery_id: deliveryRecord().delivery_id },
};

let githubDown: boolean;

// Posts the event, and waits for the refresh that it runs.
async function refresh(): Promise<void> {
  await post([event("unit.boundary", {})]);
  await whenDeliveryCrossCheckIdle(PROJECT_ID, BENCH_ID);
}

async function readCrossCheck(): Promise<{
  disagreements: Array<{ class: string }>;
  sourceError: { source: string; message: string } | null;
}> {
  const res = await readDelivery("/crosscheck");
  expect(res.status).toBe(200);
  return (await res.json()) as Awaited<ReturnType<typeof readCrossCheck>>;
}

// The rail reads the cross-check again, as its 5-second interval would.
const railReadsAgain = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({ queryKey: deliveryCrossCheckQueryKey(PROJECT_ID, BENCH_ID) });

const railRows = () => screen.queryAllByTestId("delivery-crosscheck-row");
const railSourceError = () => screen.queryByTestId("delivery-crosscheck-source-error");

declareIntegrationTest();
declareLiveDelivery(() => crossCheckRecord(SPEC) as unknown as DeliveryRecord);
beforeEach(() => {
  writeCrossCheckSpec(specFolder(), SPEC);
  githubDown = false;
  setDeliveryCrossCheckDeps({
    // The record agrees with git but for the branch of D (branch-missing), and
    // with GitHub but for the pull request of B, which a person closed
    // (pr-state-differs).
    readGit: async () => gitAnswer({ D: null }),
    resolveGitHubRepository: async () => ({ owner: "example", repo: "fixture" }),
    githubToken: async () => null,
    fetch: async (input) => {
      if (githubDown) throw new TypeError("fetch failed");
      return githubAnswer(input, { state: { B: "closed" } });
    },
    watch: () => ({ close: () => undefined }),
  });
});

describe("A GitHub failure in the cross-check over the live path", () => {
  it("SB-TC-075 a GitHub failure returns the last cross-check with a source error", async () => {
    const before = await readCrossCheck();
    expect(before.sourceError).toBeNull();
    expect(before.disagreements.map((d) => d.class)).toEqual([
      "branch-missing",
      "pr-state-differs",
    ]);
    const queryClient = renderTab();
    await waitFor(() => expect(railRows()).toHaveLength(2), { timeout: 3000 });
    expect(railSourceError()).toBeNull();

    // Step 1: GitHub fails and a refresh runs.
    githubDown = true;
    await refresh();
    const failed = await readCrossCheck();
    expect(failed.disagreements).toEqual(before.disagreements);
    expect(failed.sourceError).toMatchObject({ source: "github" });
    expect(failed.sourceError?.message).toMatch(/GitHub/);
    await railReadsAgain(queryClient);
    await waitFor(() => expect(railSourceError()).not.toBeNull(), { timeout: 3000 });
    expect(railSourceError()).toHaveTextContent("GitHub could not be read");
    expect(railRows()).toHaveLength(2);

    // Step 2: GitHub is restored and a refresh runs.
    githubDown = false;
    await refresh();
    const restored = await readCrossCheck();
    expect(restored.sourceError).toBeNull();
    expect(restored.disagreements).toEqual(before.disagreements);
    await railReadsAgain(queryClient);
    await waitFor(() => expect(railSourceError()).toBeNull(), { timeout: 3000 });
    expect(railRows()).toHaveLength(2);
  });
});
