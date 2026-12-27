// The role matrix and the lifecycle controls, through the real control, ingest
// and stream path (SB-TC-049, SB-TC-050, SB-TC-051; SB-FR-021, SB-FR-022,
// SB-US-008), and a record that does not load, from the read to the tab
// (SB-TC-016; SB-FR-009).
//
// The session launcher is a stand-in that records each launch request, as the
// executor would receive it.
//
// The server, the client and their stand-ins are in
// `client/src/test/live-delivery.tsx`.
import {
  CASES,
  declareLiveDelivery,
  event,
  live,
  operator,
  post,
  quietRecord,
  readControls,
  readDelivery,
  renderTab,
  requestAnswered,
  snapshotShown,
  writePlan,
  writeRawRecord,
} from "../../test/live-delivery";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  deliveryLaunchBlock,
  launchDeliverySession,
} from "../../../../server/services/delivery-session-launcher.js";
import { openCostView } from "../../test/delivery-views";
import { declareIntegrationTest } from "../../test/integration-test";

// Four units A, B, C and D, a stack of A, B and C, and gates after B and after
// C, running. The cases of the gate after B are met, and that of the gate after
// C is not.
const MET = ["DEMO-TC-001", "DEMO-TC-002"];
const lifecycleRecord = () => quietRecord({}, MET);

// The session verified the gate after C: its case is met, and the gate passed.
async function passTheLastGate(): Promise<void> {
  writePlan(CASES);
  await post([event("gate.changed", { gate_id: "gate-after-c", status: "passed" })]);
}

async function chipReads(word: string): Promise<void> {
  await waitFor(
    () => expect(screen.getByTestId("delivery-health-chip")).toHaveAttribute("data-health", word),
    { timeout: 3000 },
  );
}

const lifecycleButton = (name: string) =>
  within(screen.getByTestId("delivery-lifecycle-controls")).getByRole("button", { name });

declareIntegrationTest();
declareLiveDelivery(lifecycleRecord);

beforeEach(() => {
  writePlan(MET);
  vi.mocked(deliveryLaunchBlock).mockReset();
  vi.mocked(launchDeliverySession).mockReset();
  vi.mocked(launchDeliverySession).mockResolvedValue({ sessionId: "session-2" });
});

describe("Record loading over the live path", () => {
  async function readFailure(): Promise<Record<string, unknown>> {
    const res = await readDelivery();
    expect(res.status).toBe(409);
    return (await res.json()) as Record<string, unknown>;
  }

  async function errorShownWithNoControls(text: RegExp): Promise<void> {
    const callout = await screen.findByTestId("delivery-read-error", {}, { timeout: 3000 });
    expect(callout).toHaveTextContent(text);
    for (const id of [
      "delivery-decision-controls",
      "delivery-steering-controls",
      "delivery-role-controls",
      "delivery-lifecycle-controls",
    ]) {
      expect(screen.queryByTestId(id)).not.toBeInTheDocument();
    }
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  }

  it("SB-TC-016 an invalid record is rejected on load with a named error", async () => {
    // Step 1: units as an object instead of an array, then load the bench.
    const record = lifecycleRecord();
    writeRawRecord({ ...record, units: { A: record.units[0] } });
    renderTab();
    await requestAnswered("GET", "", 409);
    expect(await readFailure()).toMatchObject({ code: "DELIVERY_INVALID", field: "units" });
    await errorShownWithNoControls(/invalid units field/);

    // Step 2: an unknown contract major version.
    cleanup();
    writeRawRecord({
      ...lifecycleRecord(),
      $schema: "https://roubo.dev/schema/delivery-record/v2.0.0.json",
      schemaVersion: "2.0.0",
    });
    renderTab();
    const mismatch = await readFailure();
    expect(mismatch).toMatchObject({ code: "DELIVERY_VERSION_MISMATCH", found: "2.0.0" });
    await errorShownWithNoControls(/version 2\.0\.0/);
  });
});

describe("Role matrix over the live path", () => {
  it("SB-TC-049 a model and effort change PUTs the role, shows pending, is listed on the controls endpoint, and shows current after roles.applied", async () => {
    renderTab();
    await snapshotShown();
    // The role matrix is in the cost view (#1620).
    await openCostView();
    const row = () => screen.getByTestId("role-row-unit-coder");
    expect(row()).toHaveAttribute("data-state", "current");

    // Step 1: change the coder's model and effort, and save. The record names
    // no effort for the coder, so the effort menu starts on its placeholder.
    const user = userEvent.setup();
    const effortMenu = () => screen.getByRole("combobox", { name: "Effort of unit-coder" });
    expect(effortMenu()).toHaveValue("");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Model of unit-coder" }),
      "large",
    );
    await user.selectOptions(effortMenu(), "high");
    await user.click(
      screen.getByRole("button", { name: "Save the model and effort of unit-coder" }),
    );
    await requestAnswered("PUT", "roles", 202);
    await waitFor(() => expect(row()).toHaveAttribute("data-state", "pending"), { timeout: 3000 });
    expect(screen.getByTestId("role-pending-unit-coder")).toHaveTextContent(
      "pending · large · high · next boundary",
    );
    expect(screen.getByRole("combobox", { name: "Model of unit-coder" })).toHaveValue("fast");
    expect(effortMenu()).toHaveValue("");

    // Step 2: the tooling reads the role control from the controls endpoint.
    const read = await readControls();
    expect(read.controls).toHaveLength(1);
    expect(read.controls[0]).toMatchObject({
      control_seq: 1,
      kind: "role-change",
      target_id: "unit-coder",
      body: { tier: "large", effort: "high" },
    });

    // Step 3: the session applies it, and the row shows the new model and
    // effort as current.
    await post([
      event("roles.applied", {
        role: "unit-coder",
        tier: "large",
        effort: "high",
        control_seq: 1,
      }),
    ]);
    await waitFor(() => expect(row()).toHaveAttribute("data-state", "current"), { timeout: 3000 });
    expect(screen.getByRole("combobox", { name: "Model of unit-coder" })).toHaveValue("large");
    expect(effortMenu()).toHaveValue("high");
    expect(screen.queryByTestId("role-pending-unit-coder")).not.toBeInTheDocument();
    expect(live.bench.deliveryControlQueue?.[0]?.status).toBe("applied");
  });
});

describe("PUT /delivery/roles", () => {
  it("SB-TC-049 answers 202 with a role-change control that passes the control contract", async () => {
    const res = await operator("PUT", "roles", { role: "unit-coder", tier: "large" });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({
      kind: "role-change",
      control_seq: 1,
      target_id: "unit-coder",
      body: { tier: "large" },
      durability: "durable",
      status: "pending",
      author: { name: "Ada Operator", email: "ada@example.test" },
    });
  });

  it("SB-TC-049 (#1615) carries an effort into the role-change control's body", async () => {
    const res = await operator("PUT", "roles", {
      role: "unit-coder",
      tier: "fast",
      effort: "max",
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({
      kind: "role-change",
      target_id: "unit-coder",
      body: { tier: "fast", effort: "max" },
    });
  });

  it.each([
    ["no role", { tier: "large" }, "role"],
    ["a role the delivery does not have", { role: "reviewer", tier: "large" }, "role"],
    ["a role named toString", { role: "toString", tier: "large" }, "role"],
    ["no tier", { role: "unit-coder" }, "tier"],
    ["a blank tier", { role: "unit-coder", tier: "  " }, "tier"],
    ["a tier that is not a string", { role: "unit-coder", tier: 3 }, "tier"],
    ["a blank effort", { role: "unit-coder", tier: "large", effort: " " }, "effort"],
    ["an effort that is not a string", { role: "unit-coder", tier: "large", effort: 2 }, "effort"],
    ["a null effort", { role: "unit-coder", tier: "large", effort: null }, "effort"],
  ])("SB-TC-049 refuses a change with %s and issues nothing", async (_label, body, field) => {
    const res = await operator("PUT", "roles", body);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "INVALID_BODY", field });
    expect(live.bench.deliveryControlQueue ?? []).toHaveLength(0);
  });
});

describe("Lifecycle controls over the live path", () => {
  it("SB-TC-050 pause, wind-down with its dialog and approve post their endpoints, a resume starts no session, and the chip follows each lifecycle event", async () => {
    renderTab();
    await snapshotShown();
    const user = userEvent.setup();
    // The lifecycle controls are in the cost view (#1620).
    await openCostView(user);

    // Step 1: Pause.
    await user.click(lifecycleButton("Pause"));
    await requestAnswered("POST", "pause", 202);
    expect((await readControls()).controls).toMatchObject([{ kind: "pause", control_seq: 1 }]);
    await post([event("lifecycle.changed", { state: "paused", control_seq: 1 })]);
    await chipReads("paused");
    expect(lifecycleButton("Pause")).toBeDisabled();

    // Step 2: Wind down, confirmed in its dialog.
    await user.click(lifecycleButton("Wind down"));
    const dialog = await screen.findByRole("alertdialog", { name: "Wind down the delivery?" });
    await user.click(within(dialog).getByRole("button", { name: "Confirm wind down" }));
    await requestAnswered("POST", "wind-down", 202);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    await post([event("lifecycle.changed", { state: "wound_down", control_seq: 2 })]);
    await chipReads("wound down");
    expect(screen.getByTestId("delivery-health-chip")).toHaveTextContent("wound down");
    expect(lifecycleButton("Wind down")).toBeDisabled();

    // Step 3: Resume starts no session for a record of the old contract
    // (DCP-TC-093), and the view says so. The session itself goes on.
    await user.click(lifecycleButton("Resume"));
    await requestAnswered("POST", "resume", 409);
    expect(await screen.findByText(/does not start again/)).toBeInTheDocument();
    expect(launchDeliverySession).not.toHaveBeenCalled();
    await post([event("lifecycle.changed", { state: "running" })]);
    await chipReads("fresh");

    // Step 4: Approve, once every gating case is met.
    expect(lifecycleButton("Approve")).toBeDisabled();
    expect(screen.getByTestId("delivery-approve-reason")).toHaveTextContent("gate-after-c");
    await passTheLastGate();
    await waitFor(() => expect(lifecycleButton("Approve")).toBeEnabled(), { timeout: 3000 });
    await user.click(lifecycleButton("Approve"));
    await requestAnswered("POST", "approve", 202);
    const approval = (await readControls()).controls.find((c) => c.kind === "approval");
    expect(approval).toMatchObject({ kind: "approval", status: "delivered" });
    await post([
      event("lifecycle.changed", { state: "complete", control_seq: approval?.control_seq }),
    ]);
    await chipReads("complete");
    for (const name of ["Pause", "Wind down", "Resume", "Approve"]) {
      expect(lifecycleButton(name)).toBeDisabled();
    }
  });

  it("SB-TC-050 Cancel closes the wind-down dialog and posts nothing", async () => {
    renderTab();
    await snapshotShown();
    const user = userEvent.setup();
    await openCostView(user);
    await user.click(lifecycleButton("Wind down"));
    const dialog = await screen.findByRole("alertdialog", { name: "Wind down the delivery?" });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(live.requests.some((r) => r.path.endsWith("/wind-down"))).toBe(false);
    expect(live.bench.deliveryControlQueue ?? []).toHaveLength(0);
  });
});

describe("POST /delivery/pause, /wind-down, /resume and /approve", () => {
  it("SB-TC-050 pause and wind-down answer 202 with their controls", async () => {
    const paused = await operator("POST", "pause", { reason: "lunch" });
    expect(paused.status).toBe(202);
    expect(await paused.json()).toMatchObject({
      kind: "pause",
      body: { reason: "lunch" },
      status: "pending",
    });
    const wound = await operator("POST", "wind-down");
    expect(wound.status).toBe(202);
    expect(await wound.json()).toMatchObject({ kind: "wind-down", body: {}, control_seq: 2 });
  });

  it("SB-TC-050 refuses a pause with a reason that is not a string", async () => {
    const res = await operator("POST", "pause", { reason: 3 });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "INVALID_BODY", field: "reason" });
  });

  it("SB-FR-022 resume while the delivery is active is 409 naming the lifecycle state", async () => {
    vi.mocked(deliveryLaunchBlock).mockReturnValue("session_live");
    const res = await operator("POST", "resume");
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; code: string; state: string };
    expect(body).toMatchObject({ code: "DELIVERY_SESSION_LIVE", state: "running" });
    expect(body.error).toContain("running");
    expect(launchDeliverySession).not.toHaveBeenCalled();
  });

  it("SB-FR-022 resume of a complete delivery is 409 WRONG_LIFECYCLE_STATE", async () => {
    await post([event("lifecycle.changed", { state: "complete" })]);
    const res = await operator("POST", "resume");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: "WRONG_LIFECYCLE_STATE",
      state: "complete",
      error: "The delivery is complete, so it cannot be resumed",
    });
    expect(launchDeliverySession).not.toHaveBeenCalled();
  });

  it("SB-FR-022 pause while wound down is 409 naming the state, and issues nothing", async () => {
    await post([event("lifecycle.changed", { state: "wound_down" })]);
    const res = await operator("POST", "pause");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: "WRONG_LIFECYCLE_STATE",
      state: "wound_down",
      error: "The delivery is wound_down, so it cannot be paused",
    });
    expect(live.bench.deliveryControlQueue ?? []).toHaveLength(0);
  });

  it("SB-FR-022 wind-down of a complete delivery is 409", async () => {
    await post([event("lifecycle.changed", { state: "Complete" })]);
    const res = await operator("POST", "wind-down");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "WRONG_LIFECYCLE_STATE", state: "Complete" });
  });

  it("SB-FR-022 approve while a gating case is unmet is 409 GATING_UNMET naming the gate", async () => {
    const res = await operator("POST", "approve");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "GATING_UNMET", gates: ["gate-after-c"] });
    expect(live.bench.deliveryControlQueue ?? []).toHaveLength(0);

    await passTheLastGate();
    const approved = await operator("POST", "approve");
    expect(approved.status).toBe(202);
    expect(await approved.json()).toMatchObject({ kind: "approval" });
  });

  it("SB-FR-022 approve of a complete delivery is 409 WRONG_LIFECYCLE_STATE before any other check", async () => {
    writePlan(CASES);
    await post([event("lifecycle.changed", { state: "complete" })]);
    const res = await operator("POST", "approve");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "WRONG_LIFECYCLE_STATE", state: "complete" });
  });

  it("SB-TC-051 a lifecycle action in the wrong state is refused with a 409", async () => {
    // Step 1: resume while the delivery is active.
    vi.mocked(deliveryLaunchBlock).mockReturnValue("session_live");
    const resume = await operator("POST", "resume");
    expect(resume.status).toBe(409);
    const resumeBody = (await resume.json()) as { error: string; code: string; state: string };
    expect(resumeBody).toMatchObject({ code: "DELIVERY_SESSION_LIVE", state: "running" });
    expect(resumeBody.error).toContain("running");
    expect(launchDeliverySession).not.toHaveBeenCalled();

    // Step 2: pause while wound down.
    await post([event("lifecycle.changed", { state: "wound_down" })]);
    const pause = await operator("POST", "pause");
    expect(pause.status).toBe(409);
    expect(await pause.json()).toMatchObject({
      code: "WRONG_LIFECYCLE_STATE",
      state: "wound_down",
    });

    // Step 3: approve while a gating case is unmet. Approval is open when
    // wound down, so the refusal is the unmet gate's.
    const approve = await operator("POST", "approve");
    expect(approve.status).toBe(409);
    expect(await approve.json()).toMatchObject({ code: "GATING_UNMET", gates: ["gate-after-c"] });
    expect(live.bench.deliveryControlQueue ?? []).toHaveLength(0);
  });
});
