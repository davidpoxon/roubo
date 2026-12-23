import { expect, test, type Page } from "@playwright/test";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { loadAppShell, resetWithScenario } from "./_support/scenario.js";
import {
  ScriptedKernel,
  createScriptedBench,
  screenFixturePath,
  scriptedLayer,
  type ScriptedBench,
  type ScriptedStack,
} from "./_support/scripted-kernel.js";

// The changed ledger of the v3 Delivery tab, in the BUILT app (DCB-WU-030).
//
// DCB-TC-129 is the authoritative `e2e_flow` journey of the accept: a scripted
// kernel writes the record of a running delivery whose ledger changed outside
// the kernel, with two accepted repairs, into a real Spec Bench. The operator
// opens the change from the strip, reads each change and accepts it; the
// kernel reads one ledger.accept with the digest of the change through the
// control read of the bench, records the repair and writes the record. The
// strip then holds no item of a changed ledger, and the header counts three
// repairs. Each step runs in a labelled `test.step`, so a failure names the
// step that diverged and the owning slice.
//
// DCB-TC-130 sends each refused accept to the route, and DCB-TC-096 shows a
// value with markup and a terminal escape as text. The `ledger-home`,
// `ledger-changed` and `ledger-error` screens open from their fixture files at
// 1440 by 900 pixels, and their regions are checked in order (DCB-TC-131).

const SCENARIO = "default";
const NOW = "2026-12-15T09:00:00.000Z";
const LEDGER = "DCB-WU-030 changed ledger";
const STRIP = "DCB-WU-004 strip";
const STORE = "DCB-WU-009 control store";
const ERROR =
  'units.WU-007.status cannot go from "published" to "planned": the ledger model has no such transition.';

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ request }) => {
  await resetWithScenario(request, SCENARIO, NOW);
});

const STACKS: ScriptedStack[] = [
  {
    id: "s1",
    layers: [
      scriptedLayer("WU-001", "open"),
      scriptedLayer("WU-002", "planned", { base: "WU-001" }),
    ],
  },
];

type Pending = NonNullable<DeliveryV3Record["ledger"]["pending"]>;

/** The change of DCB-TC-129: the digest b81d07c, no error, three changes. */
function changeOf(digest = "b81d07c", error: string | null = null): Pending {
  return {
    digest,
    since: new Date(Date.now() - 2 * 60_000).toISOString(),
    error,
    changes: [
      { path: "units.WU-007.status", before: "open", after: "planned" },
      { path: "units.WU-007.round", before: 2, after: 0 },
      { path: "settings.round_limit", before: 3, after: 4 },
    ],
  };
}

function changedRecord(
  kernel: ScriptedKernel,
  pending: Pending | null,
  repairs = 2,
): DeliveryV3Record {
  return kernel.recordOf(STACKS, {
    ledger: { pending, repairs },
    controls: { handled_seq: 0, refused: [] },
  });
}

async function openDeliveryTab(page: Page, bench: ScriptedBench): Promise<void> {
  await loadAppShell(page);
  const res = await page.goto(`/projects/${bench.projectId}/benches/${bench.benchId}`);
  expect(res?.status()).toBe(200);
  await page.getByRole("tab", { name: "Delivery" }).click();
  await expect(page.getByTestId("v3-delivery-tab")).toBeVisible({ timeout: 20_000 });
}

function ledgerItems(page: Page) {
  return page.locator('[data-testid="needs-you-item"][data-kind="ledger"]');
}

// The dialog of a changed ledger. A change with an error has a title of its own.
function changeDialog(page: Page) {
  return page.getByRole("dialog", {
    name: /^(The ledger changed outside the kernel|The changed ledger has an error)$/,
  });
}

// The regions of the delivery that a changed ledger holds: the dialog of the
// change stands over them.
const HELD = ["sidebar", "header", "main-session", "needs-you", "stack-board", "rail"];

async function regionOrder(page: Page): Promise<Array<string | null>> {
  return page.evaluate(() =>
    [...document.querySelectorAll("[data-region]")].map((element) =>
      element.getAttribute("data-region"),
    ),
  );
}

test("DCB-TC-129 dcb_tc_129 see a changed ledger, accept it, and go on", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const bench = await createScriptedBench(request, "dcb-tc-129-ledger");
  const kernel = new ScriptedKernel(bench, request);
  kernel.write(changedRecord(kernel, changeOf()));

  await test.step("1. open the Delivery tab: the strip and the header", async () => {
    await openDeliveryTab(page, bench);
    const first = page.getByTestId("needs-you-item").first();
    await expect(first, STRIP).toHaveAttribute("data-kind", "ledger", { timeout: 20_000 });
    await expect(first, STRIP).toContainText("The ledger changed outside the kernel");
    await expect(page.getByTestId("v3-header-repairs"), LEDGER).toHaveText("2 repairs accepted");
  });

  await test.step("2. open the change from the strip: three rows and the accept of b81d07c", async () => {
    await ledgerItems(page).getByTestId("needs-you-open-ledger").click();
    const dialog = changeDialog(page);
    await expect(dialog, LEDGER).toBeVisible();
    const rows = dialog.getByTestId("ledger-change-row");
    await expect(rows, LEDGER).toHaveCount(3);
    const expected = [
      ["units.WU-007.status", '"open"', '"planned"'],
      ["units.WU-007.round", "2", "0"],
      ["settings.round_limit", "3", "4"],
    ];
    for (const [index, [path, before, after]] of expected.entries()) {
      const row = rows.nth(index);
      await expect(row).toHaveAttribute("data-path", String(path));
      await expect(row.getByTestId("ledger-before")).toHaveText(String(before));
      await expect(row.getByTestId("ledger-after")).toHaveText(String(after));
    }
    await expect(dialog.getByTestId("ledger-digest")).toHaveText("b81d07c");
    await expect(dialog.getByTestId("ledger-accept"), LEDGER).toHaveAttribute(
      "data-digest",
      "b81d07c",
    );
  });

  await test.step("3. press the accept: the kernel reads one ledger.accept with b81d07c", async () => {
    const sent = page.waitForResponse(
      (res) =>
        res.request().method() === "POST" && res.url().endsWith("/delivery/v3/ledger-accept"),
    );
    await changeDialog(page).getByTestId("ledger-accept").click();
    const answer = await sent;
    expect(answer.request().postDataJSON(), `${LEDGER}: the body`).toEqual({
      digest: "b81d07c",
    });
    expect(answer.status(), `${STORE}: the accept is written`).toBe(201);
    const read = await kernel.readControls(0);
    expect(read.controls, `${STORE}: one control`).toHaveLength(1);
    expect(read.controls[0]).toMatchObject({
      contract: "3.0.0",
      control_seq: 1,
      kind: "ledger.accept",
      target: null,
      data: { digest: "b81d07c" },
    });
    await expect(changeDialog(page).getByTestId("ledger-accept-state"), LEDGER).toHaveAttribute(
      "data-control-status",
      "sent",
    );
  });

  await test.step("4. the kernel applies the accept and records the repair: the strip item goes and the header counts three", async () => {
    kernel.write(
      kernel.recordOf(STACKS, {
        ledger: { pending: null, repairs: 3 },
        controls: { handled_seq: 1, refused: [] },
      }),
    );
    await expect(ledgerItems(page), STRIP).toHaveCount(0, { timeout: 20_000 });
    await expect(changeDialog(page), LEDGER).toHaveCount(0);
    await expect(page.getByTestId("v3-header-repairs"), LEDGER).toHaveText("3 repairs accepted");
  });
});

test("DCB-TC-130 dcb_tc_130 refuse a ledger accept that the record no longer matches", async ({
  request,
}) => {
  test.setTimeout(90_000);
  const bench = await createScriptedBench(request, "dcb-tc-130-ledger");
  const kernel = new ScriptedKernel(bench, request);
  const url = `/api/projects/${bench.projectId}/benches/${bench.benchId}/delivery/v3/ledger-accept`;
  const accept = async (digest: string) => request.post(url, { data: { digest } });

  await test.step("1. the record holds D2: an accept of D1 answers LEDGER_CHANGED", async () => {
    kernel.write(changedRecord(kernel, changeOf("D2")));
    const res = await accept("D1");
    expect(res.status()).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe("LEDGER_CHANGED");
    expect((await kernel.readControls(0)).controls, STORE).toHaveLength(0);
  });

  await test.step("2. the record holds no change: an accept of D2 answers NO_PENDING", async () => {
    kernel.write(changedRecord(kernel, null));
    const res = await accept("D2");
    expect(res.status()).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe("NO_PENDING");
    expect((await kernel.readControls(0)).controls, STORE).toHaveLength(0);
  });

  await test.step("3. the record holds D3 with an error: an accept of D3 answers LEDGER_INVALID", async () => {
    kernel.write(changedRecord(kernel, changeOf("D3", ERROR)));
    const res = await accept("D3");
    expect(res.status()).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe("LEDGER_INVALID");
    expect((await kernel.readControls(0)).controls, STORE).toHaveLength(0);
  });

  await test.step("4. the record holds D2 with no error: an accept of D2 answers 201", async () => {
    kernel.write(changedRecord(kernel, changeOf("D2")));
    const res = await accept("D2");
    expect(res.status()).toBe(201);
    expect(((await res.json()) as { control_seq: unknown }).control_seq).toEqual(
      expect.any(Number),
    );
    const read = await kernel.readControls(0);
    expect(read.controls, STORE).toHaveLength(1);
    expect(read.controls[0]).toMatchObject({ kind: "ledger.accept", data: { digest: "D2" } });
  });
});

test("DCB-TC-096 dcb_tc_096 a value of a changed ledger shows its characters as text", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const bench = await createScriptedBench(request, "dcb-tc-096-ledger");
  const kernel = new ScriptedKernel(bench, request);
  const markup = "<img src=x onerror=alert(1)>";
  kernel.write(
    changedRecord(kernel, {
      ...changeOf(),
      changes: [{ path: "units.WU-007.title", before: "Old", after: `${markup}\u001b[31mred` }],
    }),
  );
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    dialog.dismiss().catch(() => undefined);
  });
  await openDeliveryTab(page, bench);
  await ledgerItems(page).getByTestId("needs-you-open-ledger").click();
  const after = changeDialog(page).getByTestId("ledger-after");
  await expect(after, LEDGER).toHaveText(`"${markup}\\u001b[31mred"`);
  await expect(changeDialog(page).locator("img"), LEDGER).toHaveCount(0);
  expect(dialogs, `${LEDGER}: no script ran`).toEqual([]);
});

test("dcb_wu_030 the ledger-home screen lays out the held delivery in two columns", async ({
  page,
}) => {
  await page.goto(screenFixturePath("ledger-home"));
  await expect(page.locator('[data-region="rail"]')).toBeVisible({ timeout: 20_000 });
  expect(await regionOrder(page)).toEqual([
    "sidebar",
    "header",
    "main-session",
    "needs-you",
    "stack-board",
    "rail",
  ]);
  const board = await page.locator('[data-region="stack-board"]').boundingBox();
  const rail = await page.locator('[data-region="rail"]').boundingBox();
  if (board === null || rail === null) throw new Error("no box");
  expect(rail.x, "the rail is right of the board").toBeGreaterThanOrEqual(board.x + board.width);
  await expect(page.getByTestId("needs-you-item").first()).toHaveAttribute("data-kind", "ledger");
  await expect(page.getByTestId("v3-header-repairs")).toHaveText("2 repairs accepted");
  // The line says what the session waits for and names the wait of the
  // units, and each waiting unit of the board names it too.
  const line = page.getByRole("region", { name: "Main session" });
  await expect(line).toContainText("Waits for you to accept the ledger");
  await expect(line).toContainText("waits for you to accept a change of the ledger");
  await expect(page.getByTestId("layer-wait").first()).toContainText(
    "waits for you to accept a change of the ledger",
  );
});

test("dcb_wu_030 the ledger-changed screen shows the change view with its accept over the held delivery", async ({
  page,
}) => {
  await page.goto(screenFixturePath("ledger-changed"));
  const dialog = changeDialog(page);
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  expect(await regionOrder(page)).toEqual([...HELD, "dialog"]);
  await expect(dialog.getByTestId("ledger-change-row")).toHaveCount(3);
  await expect(dialog.getByTestId("ledger-accept")).toHaveAttribute("data-digest", "b81d07c");
  await expect(dialog.getByTestId("ledger-error")).toHaveCount(0);
});

test("DCB-TC-131 dcb_tc_131 the ledger-error screen shows the error and no accept, over the held delivery", async ({
  page,
}) => {
  await page.goto(screenFixturePath("ledger-error"));
  const dialog = changeDialog(page);
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  expect(await regionOrder(page)).toEqual([...HELD, "dialog"]);
  await expect(dialog.getByTestId("ledger-error")).toContainText(ERROR);
  await expect(dialog.getByTestId("ledger-accept")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: /accept/i })).toHaveCount(0);
  await expect(dialog.getByTestId("ledger-note")).toHaveText(
    "There is nothing to accept. Nothing starts or moves until the file is corrected or restored.",
  );
});
