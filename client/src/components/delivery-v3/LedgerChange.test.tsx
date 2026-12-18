// @vitest-environment jsdom
// The changed ledger of the v3 Delivery tab (DCB-WU-030): the strip item opens
// the change view, the view shows each change and sends the accept with the
// digest it showed, a change with an error offers no accept, and the header
// counts the accepted repairs (DCB-TC-129, DCB-TC-131). The text of an agent
// and of a changed ledger shows as text (DCB-TC-096).
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeliveryV3Control, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { localDayClockText } from "@roubo/shared/delivery-v3/selectors/run-time";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import * as api from "../../lib/api";
import { v3FixtureRecord } from "../../test/delivery-v3-fixture";
import { renderWithProviders } from "../../test/renderWithProviders";
import V3DeliveryTab from "./V3DeliveryTab";
import V3Header from "./V3Header";

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  acceptDeliveryV3Ledger: vi.fn(),
  sendDeliveryV3Control: vi.fn(),
  fetchTestbenchPlan: vi.fn(),
}));

type Pending = NonNullable<DeliveryV3Record["ledger"]["pending"]>;

const NOW = "2026-12-15T09:40:00.000Z";
const SINCE = "2026-12-15T09:37:00.000Z";
const XSS = "<img src=x onerror=alert(1)>";
const ESCAPE = "\u001b[31m";

/** The change of DCB-TC-129: the digest b81d07c, no error, three changes. */
function changed(error: string | null = null): Pending {
  return {
    digest: "b81d07c",
    since: SINCE,
    error,
    changes: [
      { path: "units.WU-007.status", before: "open", after: "planned" },
      { path: "units.WU-007.round", before: 2, after: 0 },
      { path: "settings.round_limit", before: 3, after: 4 },
    ],
  };
}

function recordOf(
  pending: Pending | null,
  repairs = 2,
  patch: Partial<DeliveryV3Record> = {},
): DeliveryV3Record {
  return { ...v3FixtureRecord(), updated_at: NOW, ledger: { pending, repairs }, ...patch };
}

function viewOf(record: DeliveryV3Record, history: DeliveryV3Control[] = []): DeliveryV3View {
  return {
    contract: "v3",
    now: NOW,
    record,
    controls: history.filter((control) => control.control_seq > record.controls.handled_seq),
    history,
    session: { id: null, state: "none", attention: null },
  };
}

function tab(view: DeliveryV3View) {
  return <V3DeliveryTab view={view} projectId="demo" benchId={4} countOn={false} />;
}

function ledgerItem(): HTMLElement {
  const item = screen
    .getAllByTestId("needs-you-item")
    .find((element) => element.dataset.kind === "ledger");
  if (item === undefined) throw new Error("no ledger item in the strip");
  return item;
}

async function openChange(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(within(ledgerItem()).getByRole("button", { name: "Review the change" }));
  return screen.findByRole("dialog", {
    name: /^The (ledger changed outside the kernel|changed ledger has an error)$/,
  });
}

beforeEach(() => {
  vi.mocked(api.acceptDeliveryV3Ledger).mockReset();
  vi.mocked(api.sendDeliveryV3Control).mockReset();
  vi.mocked(api.fetchTestbenchPlan).mockRejectedValue(new api.ApiError("no plan", 404));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("DCB-TC-129: see a changed ledger, accept it, and go on", () => {
  it("test_dcb_tc_129_the_strip_names_the_change_and_the_header_counts_two_repairs", () => {
    renderWithProviders(tab(viewOf(recordOf(changed()))));
    const strip = screen.getAllByTestId("needs-you-item");
    expect(strip[0]).toHaveAttribute("data-kind", "ledger");
    expect(strip[0]).toHaveTextContent("The ledger changed outside the kernel");
    expect(strip[0]).toHaveTextContent(
      "3 fields differ. Nothing starts or moves until you accept the change or restore the file.",
    );
    expect(screen.getByTestId("v3-header-repairs")).toHaveTextContent("2 repairs accepted");
  });

  it("shows the day of a change that the bench saw on another day than the view", async () => {
    const user = userEvent.setup();
    // Built from local calendar parts, so the case holds in any time zone.
    const since = new Date(2026, 11, 16, 10, 4).toISOString();
    const viewAt = new Date(2026, 11, 18, 9, 0).toISOString();
    const view = viewOf(recordOf({ ...changed(), since }, 2, { updated_at: viewAt }));
    renderWithProviders(tab({ ...view, now: viewAt }));
    const dialog = await openChange(user);
    expect(within(dialog).getByTestId("ledger-seen")).toHaveTextContent(
      "digest b81d07c, seen at 16 Dec, 10:04",
    );
  });

  it("test_dcb_tc_129_the_change_view_shows_each_path_before_and_after_and_the_accept_of_b81d07c", async () => {
    const user = userEvent.setup();
    renderWithProviders(tab(viewOf(recordOf(changed()))));
    const dialog = await openChange(user);
    expect(dialog).toHaveAttribute("data-region", "dialog");
    expect(within(dialog).getByTestId("ledger-digest")).toHaveTextContent("b81d07c");
    const rows = within(dialog).getAllByTestId("ledger-change-row");
    expect(
      rows.map((row) => [
        row.dataset.path,
        within(row).getByTestId("ledger-before").textContent,
        within(row).getByTestId("ledger-after").textContent,
      ]),
    ).toEqual([
      ["units.WU-007.status", '"open"', '"planned"'],
      ["units.WU-007.round", "2", "0"],
      ["settings.round_limit", "3", "4"],
    ]);
    const accept = within(dialog).getByTestId("ledger-accept");
    expect(accept).toHaveAttribute("data-digest", "b81d07c");
    expect(accept).toHaveTextContent("Accept ledger b81d07c");
    expect(accept).toHaveAttribute("data-variant", "primary");
    // The head names the digest and the time of the change, in local time.
    expect(dialog).toHaveAccessibleName("The ledger changed outside the kernel");
    expect(within(dialog).getByTestId("ledger-seen")).toHaveTextContent(
      `digest b81d07c, seen at ${localDayClockText(SINCE, NOW)}`,
    );
    expect(
      within(dialog)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual(["Field", "Before", "After"]);
    // What the accept does, then how to refuse the change.
    expect(
      within(dialog)
        .getAllByTestId("ledger-note")
        .map((note) => note.textContent),
    ).toEqual([
      "The kernel checked the changed ledger against its schema and the transition table. The accept records a repair with the source bench, and the delivery continues from the changed state.",
      "To refuse the change, restore the file. The delivery then continues from the state that the kernel wrote.",
    ]);
    expect(within(dialog).getByRole("button", { name: "Not now" })).toBeInTheDocument();
  });

  it("test_dcb_tc_129_the_accept_sends_the_digest_that_the_view_showed_and_shows_it_as_sent", async () => {
    vi.mocked(api.acceptDeliveryV3Ledger).mockResolvedValue({ control_seq: 5 });
    const user = userEvent.setup();
    renderWithProviders(tab(viewOf(recordOf(changed()))));
    const dialog = await openChange(user);
    await user.click(within(dialog).getByTestId("ledger-accept"));
    expect(api.acceptDeliveryV3Ledger).toHaveBeenCalledTimes(1);
    expect(api.acceptDeliveryV3Ledger).toHaveBeenCalledWith("demo", 4, { digest: "b81d07c" });
    const state = await within(dialog).findByTestId("ledger-accept-state");
    expect(state).toHaveAttribute("data-control-status", "sent");
    expect(state).toHaveAttribute("data-control-kind", "ledger.accept");
    // While the kernel has not read it, the accept is not sent twice.
    expect(within(dialog).getByTestId("ledger-accept")).toBeDisabled();
  });

  it("test_dcb_tc_129_once_the_kernel_applies_the_accept_the_strip_and_the_dialog_go_and_the_header_counts_three", async () => {
    vi.mocked(api.acceptDeliveryV3Ledger).mockResolvedValue({ control_seq: 1 });
    const user = userEvent.setup();
    const { rerender } = renderWithProviders(tab(viewOf(recordOf(changed()))));
    const dialog = await openChange(user);
    await user.click(within(dialog).getByTestId("ledger-accept"));
    await within(dialog).findByTestId("ledger-accept-state");
    rerender(
      tab(
        viewOf(recordOf(null, 3, { controls: { handled_seq: 1, refused: [] } }), [
          {
            contract: "3.0.0",
            control_seq: 1,
            at: NOW,
            author: "Ada Operator",
            kind: "ledger.accept",
            target: null,
            data: { digest: "b81d07c" },
          },
        ]),
      ),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen.queryAllByTestId("needs-you-item").filter((item) => item.dataset.kind === "ledger"),
    ).toHaveLength(0);
    expect(screen.getByTestId("v3-header-repairs")).toHaveTextContent("3 repairs accepted");
  });

  it("dcb_wu_030_a_resolved_change_closes_the_view_and_a_later_change_does_not_open_it_by_itself", async () => {
    const user = userEvent.setup();
    const { rerender } = renderWithProviders(tab(viewOf(recordOf(changed()))));
    await openChange(user);
    rerender(tab(viewOf(recordOf(null, 3))));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    rerender(tab(viewOf(recordOf({ ...changed(), digest: "c9a0f11" }, 3))));
    expect(ledgerItem()).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    // The operator opens the new change from the strip.
    const dialog = await openChange(user);
    expect(within(dialog).getByTestId("ledger-digest")).toHaveTextContent("c9a0f11");
  });

  it("dcb_wu_030_a_change_that_comes_back_with_the_same_digest_does_not_open_the_view_by_itself", async () => {
    const user = userEvent.setup();
    const { rerender } = renderWithProviders(tab(viewOf(recordOf(changed()))));
    await openChange(user);
    rerender(tab(viewOf(recordOf(null))));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    rerender(tab(viewOf(recordOf(changed()))));
    expect(ledgerItem()).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("dcb_wu_030_a_change_of_another_digest_closes_the_view_that_showed_the_old_one", async () => {
    const user = userEvent.setup();
    const { rerender } = renderWithProviders(tab(viewOf(recordOf(changed()))));
    await openChange(user);
    rerender(tab(viewOf(recordOf({ ...changed(), digest: "c9a0f11" }))));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("dcb_wu_030_a_phase_that_does_not_permit_the_accept_offers_none_and_says_why", async () => {
    const user = userEvent.setup();
    renderWithProviders(tab(viewOf(recordOf(changed(), 2, { phase: "wound_down" }))));
    const dialog = await openChange(user);
    expect(within(dialog).queryByTestId("ledger-accept")).toBeNull();
    expect(within(dialog).getByTestId("ledger-note")).toHaveTextContent(
      "does not permit ledger.accept",
    );
    // With no accept, the one button closes the dialog.
    expect(within(dialog).getByRole("button", { name: "Close" })).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Not now" })).toBeNull();
  });

  it("dcb_wu_030_a_refused_accept_shows_the_reason_of_the_bench", async () => {
    vi.mocked(api.acceptDeliveryV3Ledger).mockRejectedValue(
      new api.ApiError(
        "The ledger changed after the view showed it. Read the new change, then accept it.",
        409,
        "LEDGER_CHANGED",
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(tab(viewOf(recordOf(changed()))));
    const dialog = await openChange(user);
    await user.click(within(dialog).getByTestId("ledger-accept"));
    expect(await within(dialog).findByTestId("ledger-accept-error")).toHaveTextContent(
      "The ledger changed after the view showed it.",
    );
    expect(within(dialog).queryByTestId("ledger-accept-state")).toBeNull();
    expect(within(dialog).getByTestId("ledger-accept")).toBeEnabled();
  });

  it("dcb_wu_030_not_now_closes_the_change_view_sends_nothing_and_the_strip_item_stays", async () => {
    const user = userEvent.setup();
    renderWithProviders(tab(viewOf(recordOf(changed()))));
    const dialog = await openChange(user);
    await user.click(within(dialog).getByRole("button", { name: "Not now" }));
    expect(api.acceptDeliveryV3Ledger).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(ledgerItem()).toBeInTheDocument();
  });
});

describe("DCB-TC-131: a changed ledger with an error offers no accept", () => {
  const ERROR =
    'units.WU-007.status cannot go from "published" to "planned": the ledger model has no such transition.';

  it("test_dcb_tc_131_the_dialog_shows_the_error_says_that_nothing_moves_and_has_no_accept", async () => {
    const user = userEvent.setup();
    renderWithProviders(tab(viewOf(recordOf(changed(ERROR)))));
    expect(ledgerItem()).toHaveTextContent("The ledger changed outside the kernel");
    const dialog = await openChange(user);
    expect(within(dialog).getByTestId("ledger-error")).toHaveTextContent(ERROR);
    expect(within(dialog).queryByTestId("ledger-accept")).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /accept/i })).toBeNull();
    expect(within(dialog).getByTestId("ledger-note")).toHaveTextContent(
      /^There is nothing to accept\. Nothing starts or moves until the file is corrected or restored\.$/,
    );
    // The dialog of an error has its own title, keeps the rows of the change,
    // and its one button closes it.
    expect(dialog).toHaveAccessibleName("The changed ledger has an error");
    expect(within(dialog).getByTestId("ledger-error")).toHaveTextContent(
      "The kernel cannot accept this ledger",
    );
    expect(within(dialog).getAllByTestId("ledger-change-row")).toHaveLength(3);
    const buttons = within(dialog).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual(["Close"]);
    expect(buttons[0]).toHaveAttribute("data-variant", "primary");
  });

  it("test_dcb_tc_131_the_waiting_units_and_the_line_main_session_name_the_wait_ledger_change_as_text", () => {
    const base = recordOf(changed(ERROR));
    const wait = { reason: "ledger_change", since: SINCE, on: [] };
    const record: DeliveryV3Record = {
      ...base,
      stacks: base.stacks.map((stack) => ({
        ...stack,
        layers: stack.layers.map((layer) =>
          layer.state === "merged" ? layer : { ...layer, wait },
        ),
      })),
    };
    renderWithProviders(tab(viewOf(record)));
    // Each waiting unit shows the reason as text on its layer.
    const waits = screen.getAllByTestId("layer-wait");
    expect(waits.length).toBeGreaterThan(0);
    for (const each of waits) {
      expect(each).toHaveTextContent("waits for you to accept a change of the ledger");
    }
    // The line says what the session waits for, and names the wait of the
    // units too.
    const line = screen.getByRole("region", { name: "Main session" });
    expect(line).toHaveTextContent("Waits for you to correct the ledger");
    expect(line).toHaveTextContent("waits for you to accept a change of the ledger");
  });
});

describe("DCB-TC-096: show the text of an agent as text", () => {
  const TEXT = `${XSS}${ESCAPE}red`;

  it("test_dcb_tc_096_a_value_of_a_changed_ledger_shows_its_characters_as_text_and_runs_no_script", async () => {
    const alert = vi.fn();
    vi.stubGlobal("alert", alert);
    const user = userEvent.setup();
    const pending: Pending = {
      ...changed(),
      changes: [{ path: "units.WU-007.title", before: "Old", after: TEXT }],
    };
    renderWithProviders(tab(viewOf(recordOf(pending))));
    const dialog = await openChange(user);
    const after = within(dialog).getByTestId("ledger-after");
    expect(after.textContent).toBe(`"${XSS}\\u001b[31mred"`);
    expect(dialog.querySelector("img")).toBeNull();
    expect(alert).not.toHaveBeenCalled();
  });

  it("test_dcb_tc_096_a_reply_in_the_talk_and_a_decision_show_their_characters_as_text_and_run_no_script", () => {
    const alert = vi.fn();
    vi.stubGlobal("alert", alert);
    const base = recordOf(null);
    const decision = base.decisions[0];
    if (decision === undefined) throw new Error("no decision in the fixture");
    const record: DeliveryV3Record = {
      ...base,
      decisions: [{ ...decision, question: TEXT, options: [TEXT, "On the control"] }],
      thread: [{ id: "t-9", decision: null, from: "agent", text: TEXT, at: NOW }],
    };
    renderWithProviders(
      <V3DeliveryTab
        view={viewOf(record)}
        projectId="demo"
        benchId={4}
        countOn={false}
        initialView={{ name: "decisions", decision: decision.id }}
      />,
    );
    const card = screen.getByTestId("decision-card");
    expect(card.textContent).toContain(TEXT);
    const reply = screen
      .getAllByTestId("talk-entry")
      .find((entry) => entry.textContent?.includes(XSS));
    expect(reply?.textContent).toContain(TEXT);
    expect(document.querySelector("img")).toBeNull();
    expect(alert).not.toHaveBeenCalled();
  });
});

describe("the header counts the accepted repairs", () => {
  it("dcb_tc_129_shows_one_repair_in_the_singular_and_no_count_with_none", () => {
    const { rerender } = renderWithProviders(<V3Header record={recordOf(null, 1)} />);
    expect(screen.getByTestId("v3-header-repairs")).toHaveTextContent("1 repair accepted");
    rerender(<V3Header record={recordOf(null, 0)} />);
    expect(screen.queryByTestId("v3-header-repairs")).toBeNull();
  });
});
