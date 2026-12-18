import { expect, test, type Page } from "@playwright/test";
import type { DeliveryV3Decision, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { loadAppShell, resetWithScenario } from "./_support/scenario.js";
import {
  ScriptedKernel,
  createScriptedBench,
  scriptedLayer,
  type ScriptedBench,
  type ScriptedStack,
} from "./_support/scripted-kernel.js";

// The talk with the agent of the v3 Delivery tab, in the BUILT app
// (DCB-WU-010).
//
// DCB-TC-095 is the authoritative `e2e_flow` journey of the talk: a scripted
// kernel writes the record of a running delivery into a real Spec Bench, reads
// each thread.message through the control read of the bench, and writes its
// reply in the `thread` of the record. Each step runs in a labelled
// `test.step`, so a failure names the step that diverged and the owning
// slice.

const SCENARIO = "default";
const NOW = "2026-12-15T09:00:00.000Z";
const TALK = "DCB-WU-010 talk";
const STORE = "DCB-WU-009 control store";
const QUESTION = "Why is WU-005 above WU-004?";
const REPLY = "WU-005 builds on the strip of WU-004, so it stands above it.";
const ABOUT = "Why not show it in the talk?";
const ABOUT_REPLY = "The talk scrolls away; the control stays where it was sent.";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ request }) => {
  await resetWithScenario(request, SCENARIO, NOW);
});

async function openDeliveryTab(page: Page, bench: ScriptedBench): Promise<void> {
  await loadAppShell(page);
  const res = await page.goto(`/projects/${bench.projectId}/benches/${bench.benchId}`);
  expect(res?.status()).toBe(200);
  await page.getByRole("tab", { name: "Delivery" }).click();
  await expect(page.getByTestId("v3-delivery-tab")).toBeVisible({ timeout: 20_000 });
}

const STACKS: ScriptedStack[] = [
  {
    id: "s2",
    layers: [
      scriptedLayer("WU-004", "published"),
      scriptedLayer("WU-005", "open", { base: "WU-004" }),
    ],
  },
];

const DECISION: DeliveryV3Decision = {
  id: "D-1",
  kind: "choice",
  unit: "WU-005",
  case: null,
  question: "Where does the bench show the reason of a refused control?",
  options: ["On the control", "In the talk"],
  default: "On the control",
  evidence: null,
  significant: true,
  status: "raised",
  answer: null,
  rationale: null,
  affected_units: ["WU-005"],
  by: null,
  note: null,
  raised_at: new Date(Date.now() - 3 * 60_000).toISOString(),
  resolved_at: null,
};

type Thread = DeliveryV3Record["thread"];

function record(kernel: ScriptedKernel, thread: Thread, handled: number): DeliveryV3Record {
  return kernel.recordOf(STACKS, {
    decisions: [DECISION],
    thread,
    controls: { handled_seq: handled, refused: [] },
  });
}

function entry(
  id: string,
  from: Thread[number]["from"],
  text: string,
  decision: string | null = null,
): Thread[number] {
  return { id, decision, from, text, at: new Date().toISOString() };
}

test("DCB-TC-095 dcb_tc_095 talk with the agent about the delivery and read its reply", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const bench = await createScriptedBench(request, "dcb-tc-095-talk");
  const kernel = new ScriptedKernel(bench, request);
  kernel.write(record(kernel, [], 0));
  let thread: Thread = [];

  await test.step("1. write the question in the talk: the kernel reads a thread.message with a target of null, and the talk says it arrives at the next yield", async () => {
    await openDeliveryTab(page, bench);
    const talk = page.locator('[data-region="rail"]').getByTestId("v3-talk");
    const sent = page.waitForResponse(
      (res) => res.request().method() === "POST" && res.url().endsWith("/delivery/v3/controls"),
    );
    await talk.getByLabel("Message", { exact: true }).fill(QUESTION);
    await talk.getByRole("button", { name: "Send" }).click();
    expect((await sent).status(), `${STORE}: the message is written`).toBe(201);
    const read = await kernel.readControls(0);
    expect(read.controls, STORE).toHaveLength(1);
    expect(read.controls[0], TALK).toMatchObject({
      kind: "thread.message",
      target: null,
      data: { text: QUESTION },
    });
    const message = talk.getByTestId("talk-entry").last();
    await expect(message, TALK).toContainText(QUESTION);
    await expect(message.getByTestId("talk-entry-pending"), TALK).toHaveText(
      "Sent. It arrives at the next yield.",
    );
  });

  await test.step("2. the kernel writes the reply in the thread: the talk shows it under the message", async () => {
    thread = [entry("t-1", "operator", QUESTION), entry("t-2", "agent", REPLY)];
    kernel.write(record(kernel, thread, 1));
    const talk = page.locator('[data-region="rail"]').getByTestId("v3-talk");
    const entries = talk.getByTestId("talk-entry");
    await expect(entries, TALK).toHaveCount(2, { timeout: 15_000 });
    await expect(entries.nth(0), TALK).toContainText(QUESTION);
    await expect(entries.nth(1), TALK).toHaveAttribute("data-from", "agent");
    await expect(entries.nth(1), TALK).toContainText(REPLY);
    await expect(talk.getByTestId("talk-entry-pending"), TALK).toHaveCount(0);
  });

  await test.step("3. open the decision and ask about it: the kernel reads a thread.message with its id, and the reply shows in the same talk with its name", async () => {
    await page.locator('[data-region="rail"]').getByTestId("v3-open-decisions").click();
    const card = page.locator('[data-testid="decision-card"][data-decision="D-1"]');
    await expect(card, TALK).toBeVisible();
    await card.getByRole("button", { name: "Ask about this decision" }).click();
    const talk = page.getByTestId("v3-talk");
    await talk.getByLabel(`Message about D-1 · ${DECISION.question}`).fill(ABOUT);
    const sent = page.waitForResponse(
      (res) => res.request().method() === "POST" && res.url().endsWith("/delivery/v3/controls"),
    );
    await talk.getByRole("button", { name: "Send" }).click();
    expect((await sent).status(), STORE).toBe(201);
    const read = await kernel.readControls(1);
    expect(read.controls, STORE).toHaveLength(1);
    expect(read.controls[0], TALK).toMatchObject({
      kind: "thread.message",
      target: "D-1",
      data: { text: ABOUT },
    });
    thread = [
      ...thread,
      entry("t-3", "operator", ABOUT, "D-1"),
      entry("t-4", "agent", ABOUT_REPLY, "D-1"),
    ];
    kernel.write(record(kernel, thread, 2));
    const entries = talk.getByTestId("talk-entry");
    await expect(entries, TALK).toHaveCount(4, { timeout: 15_000 });
    // The same talk: the earlier exchange is still there, above the new one.
    await expect(entries.nth(1), TALK).toContainText(REPLY);
    const reply = entries.nth(3);
    await expect(reply, TALK).toHaveAttribute("data-from", "agent");
    await expect(reply, TALK).toHaveAttribute("data-decision", "D-1");
    await expect(reply.getByTestId("talk-entry-decision"), TALK).toHaveText(
      `about D-1 · ${DECISION.question}`,
    );
    await expect(reply, TALK).toContainText(ABOUT_REPLY);
  });
});
