// The mode switch of the delivery's controls, through the real control, ingest
// and stream path (SB-TC-084; SB-FR-032, SB-US-013).
//
// The server, the client and their stand-ins are in
// `client/src/test/live-delivery.tsx`.
import {
  BENCH_ID,
  declareLiveDelivery,
  event,
  live,
  openStream,
  operator,
  post,
  PROJECT_ID,
  quietRecord,
  readControls,
  readDelivery,
  renderLive,
  requestAnswered,
  snapshotShown,
  streamsOpen,
  writeRecord,
} from "../../test/live-delivery";
import { useQuery } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Bench } from "@roubo/shared";
import * as stateService from "../../../../server/services/state.js";
import { openCostView } from "../../test/delivery-views";
import { declareIntegrationTest } from "../../test/integration-test";
import VariantBadge from "../VariantBadge";
import DeliveryTabPanel from "./DeliveryTabPanel";
import { makeQueryClient } from "../../test/renderWithProviders";

// In attended mode, with nothing pending and no review waiting.
const attended = () => quietRecord({ mode: { value: "attended", pending: null } });

// The variant badge of the bench card, as BenchCard renders it, over the bench
// list that the client holds: the list is seeded once and never fetched again,
// so only the stream's patch can change the mode it names.
function BenchCardBadge() {
  const benches = useQuery<Bench[]>({
    queryKey: ["benches"],
    queryFn: () => Promise.resolve([]),
    staleTime: Infinity,
  });
  const card = benches.data?.find((b) => b.projectId === PROJECT_ID && b.id === BENCH_ID);
  if (card === undefined) return null;
  return <VariantBadge variant={card.variant} decisionMode={card.deliveryDecisionMode} />;
}

function renderWithCard(): void {
  const queryClient = makeQueryClient();
  queryClient.setQueryData<Bench[]>(["benches"], [{ ...live.bench }]);
  renderLive(
    <>
      <BenchCardBadge />
      <DeliveryTabPanel bench={live.bench} />
    </>,
    queryClient,
  );
}

const putMode = (body: unknown) => operator("PUT", "mode", body);
const modeControl = () => screen.getByTestId("delivery-mode-control");
const segment = (name: "Attended" | "Auto") => within(modeControl()).getByRole("radio", { name });

declareIntegrationTest();
declareLiveDelivery(attended, { deliveryDecisionMode: "attended" });

describe("Mode switch over the live path", () => {
  it("SB-TC-084 a switch to auto shows pending with attended selected, is read by the tooling, and applies on its mode.changed read-back", async () => {
    renderWithCard();
    await snapshotShown();
    // The mode control is in the cost view (#1620).
    await openCostView();
    await waitFor(() => expect(screen.getByTestId("bench-variant-badge")).toBeInTheDocument());
    expect(segment("Attended")).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByTestId("decision-mode-pending")).not.toBeInTheDocument();
    expect(screen.getByTestId("delivery-mode-label")).toHaveTextContent("attended mode");
    expect(screen.getByTestId("bench-variant-badge")).toHaveTextContent(/^Spec Bench$/);

    // Step 1: select Auto. The request answers 202, the badge shows, and
    // Attended stays the selected segment.
    const user = userEvent.setup();
    await user.click(segment("Auto"));
    await requestAnswered("PUT", "mode", 202);
    await waitFor(() => expect(screen.getByTestId("decision-mode-pending")).toBeInTheDocument(), {
      timeout: 3000,
    });
    expect(screen.getByTestId("decision-mode-pending")).toHaveTextContent(
      "pending · next boundary",
    );
    expect(segment("Attended")).toHaveAttribute("aria-checked", "true");
    expect(segment("Auto")).toHaveAttribute("aria-checked", "false");
    expect(screen.getByTestId("delivery-mode-label")).toHaveTextContent("attended mode");
    const [issued] = live.bench.deliveryControlQueue ?? [];
    expect(issued).toMatchObject({ kind: "mode_switch", body: { mode: "auto" } });

    // Step 2: the tooling reads the mode_switch control from the controls endpoint.
    const read = await readControls();
    expect(read.controls).toHaveLength(1);
    expect(read.controls[0]).toMatchObject({
      control_seq: issued?.control_seq,
      kind: "mode_switch",
      body: { mode: "auto" },
    });
    // The read alone moves nothing.
    expect(segment("Attended")).toHaveAttribute("aria-checked", "true");

    // Step 3: the session applies it. Auto is selected, the badge is gone, and
    // the shell and the bench card both name auto mode.
    await post([event("mode.changed", { value: "auto", control_seq: issued?.control_seq })]);
    await waitFor(() => expect(segment("Auto")).toHaveAttribute("aria-checked", "true"), {
      timeout: 3000,
    });
    expect(segment("Attended")).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByTestId("decision-mode-pending")).not.toBeInTheDocument();
    expect(screen.getByTestId("delivery-mode-label")).toHaveTextContent("auto mode");
    await waitFor(
      () =>
        expect(screen.getByTestId("bench-variant-badge")).toHaveTextContent("Spec Bench · auto"),
      { timeout: 3000 },
    );
    expect(live.bench.deliveryControlQueue?.[0]?.status).toBe("applied");
    expect(live.bench.deliveryDecisionMode).toBe("auto");
    expect(stateService.updateBench).toHaveBeenLastCalledWith(
      expect.objectContaining({ deliveryDecisionMode: "auto" }),
    );

    // Step 4: Auto again is 409 MODE_UNCHANGED, and issues nothing.
    const again = await putMode({ mode: "auto" });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: "MODE_UNCHANGED", mode: "auto" });
    expect(live.bench.deliveryControlQueue ?? []).toHaveLength(1);
  });

  it("SB-TC-084 a record that already states auto, with its mode.changed at or below last_event_seq, moves the bench card and the persisted bench to auto", async () => {
    renderWithCard();
    await snapshotShown();
    await streamsOpen();
    expect(screen.getByTestId("bench-variant-badge")).toHaveTextContent(/^Spec Bench$/);

    // The session writes the record in auto first, with a last_event_seq that
    // covers its mode.changed, and only then posts that event with the next
    // one: the bench skips the mode.changed and accepts only the next event.
    const changed = event("mode.changed", { value: "auto" });
    writeRecord(
      quietRecord({
        mode: { value: "auto", pending: null },
        last_event_seq: changed.seq,
      }),
    );
    await post([changed, event("lifecycle.changed", { state: "running" })]);

    await waitFor(
      () =>
        expect(screen.getByTestId("bench-variant-badge")).toHaveTextContent("Spec Bench · auto"),
      { timeout: 3000 },
    );
    await waitFor(
      () => expect(screen.getByTestId("delivery-mode-label")).toHaveTextContent("auto mode"),
      { timeout: 3000 },
    );
    expect(live.bench.deliveryDecisionMode).toBe("auto");
    expect(stateService.updateBench).toHaveBeenLastCalledWith(
      expect.objectContaining({ deliveryDecisionMode: "auto" }),
    );
  });

  it("SB-TC-084 a record that states auto with no event posted moves the persisted bench to auto on its next load", async () => {
    writeRecord(quietRecord({ mode: { value: "auto", pending: null } }));
    const frames = await openStream();

    const res = await readDelivery();
    expect(res.status).toBe(200);
    expect(live.bench.deliveryDecisionMode).toBe("auto");
    expect(stateService.updateBench).toHaveBeenCalledTimes(1);
    expect(stateService.updateBench).toHaveBeenLastCalledWith(
      expect.objectContaining({ deliveryDecisionMode: "auto" }),
    );
    await waitFor(
      () =>
        expect(frames).toContainEqual(
          expect.objectContaining({
            type: "bench-decision-mode",
            projectId: PROJECT_ID,
            benchId: BENCH_ID,
            decisionMode: "auto",
          }),
        ),
      { timeout: 3000 },
    );

    // A second load of the same record moves nothing.
    await readDelivery();
    expect(stateService.updateBench).toHaveBeenCalledTimes(1);
  });

  it("SB-TC-084 an attached bench takes the mode of its record on the first load", async () => {
    live.bench = { ...live.bench, deliveryBindMode: "attach" };
    delete live.bench.deliveryDecisionMode;
    writeRecord(quietRecord({ mode: { value: "auto", pending: null } }));

    const res = await readDelivery();
    expect(res.status).toBe(200);
    expect(live.bench.deliveryDecisionMode).toBe("auto");
    expect(stateService.updateBench).toHaveBeenLastCalledWith(
      expect.objectContaining({ deliveryDecisionMode: "auto" }),
    );
  });

  it("SB-TC-084 a mode.changed to the mode already in effect saves nothing and broadcasts no bench-decision-mode", async () => {
    const frames = await openStream();

    await post([event("mode.changed", { value: "attended" })]);
    // The batch's delivery frame arrives, so a mode frame would have too.
    await waitFor(
      () => expect(frames).toContainEqual(expect.objectContaining({ type: "delivery" })),
      { timeout: 3000 },
    );
    expect(live.bench.deliveryDecisionMode).toBe("attended");
    expect(stateService.updateBench).not.toHaveBeenCalled();
    expect(frames).not.toContainEqual(expect.objectContaining({ type: "bench-decision-mode" }));
  });
});

describe("PUT /delivery/mode", () => {
  it("SB-TC-084 answers 202 with a mode_switch control that passes the control contract", async () => {
    const res = await putMode({ mode: "auto" });
    expect(res.status).toBe(202);
    const control = (await res.json()) as Record<string, unknown>;
    expect(control).toMatchObject({
      kind: "mode_switch",
      control_seq: 1,
      body: { mode: "auto" },
      durability: "durable",
      status: "pending",
      author: { name: "Ada Operator", email: "ada@example.test" },
    });
    expect(control).not.toHaveProperty("target_id");
    // The switch asked for a mode; it is not in effect until the read-back.
    expect(live.bench.deliveryDecisionMode).toBe("attended");
  });

  it.each([
    ["no mode", {}],
    ["a mode outside the vocabulary", { mode: "manual" }],
    ["a mode that is not a string", { mode: 1 }],
    ["a mode in another case", { mode: "Auto" }],
  ])("SB-TC-084 refuses a switch with %s as 400 and issues nothing", async (_label, body) => {
    const res = await putMode(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "INVALID_BODY", field: "mode" });
    expect(live.bench.deliveryControlQueue ?? []).toHaveLength(0);
  });

  it("SB-TC-084 answers 404 NOT_SPEC_BENCH for a bench that is not a Spec Bench", async () => {
    live.bench = { ...live.bench, variant: undefined };
    const res = await putMode({ mode: "auto" });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "NOT_SPEC_BENCH" });
  });

  it("SB-TC-084 answers 409 MODE_UNCHANGED for the mode in effect with none pending", async () => {
    const res = await putMode({ mode: "attended" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "MODE_UNCHANGED", mode: "attended" });
    expect(live.bench.deliveryControlQueue ?? []).toHaveLength(0);
  });

  it("SB-TC-084 the mode in effect with another switch pending issues a switch back", async () => {
    const toAuto = await putMode({ mode: "auto" });
    expect(toAuto.status).toBe(202);
    const back = await putMode({ mode: "attended" });
    expect(back.status).toBe(202);
    expect(await back.json()).toMatchObject({
      kind: "mode_switch",
      control_seq: 2,
      body: { mode: "attended" },
    });
  });

  it("SB-TC-084 the mode in effect with the record's own switch pending is not unchanged", async () => {
    writeRecord(quietRecord({ mode: { value: "attended", pending: "auto" } }));
    const res = await putMode({ mode: "attended" });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ kind: "mode_switch", body: { mode: "attended" } });
  });

  it("SB-TC-084 the same switch again while it waits answers 202 with the waiting control", async () => {
    const first = (await (await putMode({ mode: "auto" })).json()) as { control_seq: number };
    await readControls();
    const again = await putMode({ mode: "auto" });
    expect(again.status).toBe(202);
    expect(await again.json()).toMatchObject({
      kind: "mode_switch",
      control_seq: first.control_seq,
      status: "delivered",
    });
    expect(live.bench.deliveryControlQueue ?? []).toHaveLength(1);
  });

  it("SB-TC-084 is never blocked: a paused delivery with gates claimed past their results still switches", async () => {
    // The record claims both gates passed, which no results file in the
    // workspace backs, and the delivery is paused: neither holds a switch back.
    const record = attended();
    writeRecord({
      ...record,
      lifecycle: { ...record.lifecycle, state: "paused" },
      stack: {
        ...record.stack,
        gates: record.stack.gates.map((gate) => ({ ...gate, status: "passed" })),
      },
    });
    const res = await putMode({ mode: "auto" });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ kind: "mode_switch", body: { mode: "auto" } });
  });
});
