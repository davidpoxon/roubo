import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "vitest-axe";
import { expectNoAxeFindings } from "../test/axe";
import { renderWithProviders } from "../test/renderWithProviders";
import SplitLayout from "./SplitLayout";
import type { SplitNode } from "../lib/split-layout";

const SESSIONS = ["1", "2", "3"].map((id) => ({ id, label: `Terminal ${id}` }));
const pane = (sessionId: string): SplitNode => ({ type: "pane", sessionId });

const TWO: SplitNode = {
  type: "split",
  dir: "row",
  sizes: [0.5, 0.5],
  children: [pane("1"), pane("2")],
};
const THREE: SplitNode = {
  ...TWO,
  children: [
    pane("1"),
    { type: "split", dir: "column", sizes: [0.5, 0.5], children: [pane("2"), pane("3")] },
  ],
};

/** The layout with a parent that keeps the tree, as the terminal tabs do. */
function renderLayout(
  initial: SplitNode,
  { tornOff = [], inBrowser = false }: { tornOff?: string[]; inBrowser?: boolean } = {},
) {
  const onChange = vi.fn();
  const onSplit = vi.fn();
  const onTearOff = vi.fn();
  const onToTab = vi.fn();
  function Parent() {
    const [root, setRoot] = useState(initial);
    return (
      <SplitLayout
        root={root}
        sessions={SESSIONS}
        activeSessionId="1"
        onChange={(next) => {
          onChange(next);
          setRoot(next);
        }}
        tornOff={new Set(tornOff)}
        onSplit={onSplit}
        onTearOff={inBrowser ? undefined : onTearOff}
        onToTab={onToTab}
        renderSession={(id) => <textarea aria-label={`Input ${id}`} />}
      />
    );
  }
  return { ...renderWithProviders(<Parent />), onChange, onSplit, onTearOff, onToTab };
}

const terminal = (id: string) => screen.getByRole("group", { name: `Terminal ${id}` });
const separator = (orientation: "vertical" | "horizontal") => {
  const found = screen
    .getAllByRole("separator", { name: "Resize panes" })
    .find((element) => element.getAttribute("aria-orientation") === orientation);
  if (!found) throw new Error(`no ${orientation} separator`);
  return found;
};

describe("SplitLayout: separators by keyboard", () => {
  it("has separators with a role, an orientation and a value that the Tab key reaches, and no axe finding (MBI-TC-026)", async () => {
    const { container } = renderLayout(THREE);
    const user = userEvent.setup();

    for (const orientation of ["vertical", "horizontal"] as const) {
      expect(separator(orientation)).toHaveAttribute("aria-valuenow", "50");
      expect(separator(orientation)).toHaveAttribute("aria-valuemin", "10");
      expect(separator(orientation)).toHaveAttribute("aria-valuemax", "90");
    }
    // A terminal takes the Tab key, so each control comes before the first terminal.
    const reached: Array<Element | null> = [];
    for (let i = 0; i < 5; i++) {
      await user.tab();
      reached.push(document.activeElement);
    }
    expect(reached).toEqual([
      screen.getByRole("button", { name: "Pane menu for Terminal 1" }),
      separator("vertical"),
      screen.getByRole("button", { name: "Pane menu for Terminal 2" }),
      separator("horizontal"),
      screen.getByRole("button", { name: "Pane menu for Terminal 3" }),
    ]);
    expectNoAxeFindings(await axe(container));
  });

  it("moves 2 percent for an arrow key and 10 percent with Shift (MBI-TC-026)", async () => {
    renderLayout(THREE);
    const user = userEvent.setup();

    separator("vertical").focus();
    await user.keyboard("{ArrowRight}");
    expect(separator("vertical")).toHaveAttribute("aria-valuenow", "52");
    expect(terminal("1")).toHaveStyle({ width: "52%" });
    await user.keyboard("{Shift>}{ArrowLeft}{/Shift}");
    expect(separator("vertical")).toHaveAttribute("aria-valuenow", "42");
    // The keys of the other direction do nothing.
    await user.keyboard("{ArrowDown}");
    expect(separator("vertical")).toHaveAttribute("aria-valuenow", "42");

    separator("horizontal").focus();
    await user.keyboard("{Shift>}{ArrowDown}{/Shift}{ArrowUp}");
    expect(separator("horizontal")).toHaveAttribute("aria-valuenow", "58");
  });

  it("does not follow a key that is held down faster than a terminal may resize", async () => {
    const { onChange } = renderLayout(TWO);
    separator("vertical").focus();
    vi.spyOn(Event.prototype, "timeStamp", "get")
      .mockReturnValueOnce(1000)
      .mockReturnValueOnce(1000)
      .mockReturnValue(1030);
    await userEvent.keyboard("{ArrowRight>4/}");
    expect(onChange).toHaveBeenCalledOnce();
    vi.restoreAllMocks();
  });
});

describe("SplitLayout: separators by pointer", () => {
  beforeEach(() => {
    // jsdom has no layout and no pointer capture.
    HTMLElement.prototype.setPointerCapture = vi.fn();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 1000, 500),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Reflect.deleteProperty(HTMLElement.prototype, "setPointerCapture");
  });

  it("gives the panes at most 20 sizes in a drag of one second, and keeps the last one on the release (MBI-TC-023)", async () => {
    vi.useFakeTimers();
    const user = userEvent.setup({ delay: null });
    const { onChange } = renderLayout(TWO);
    const target = separator("vertical");
    /** One event of the pointer, and then 10 ms on the clock, which stands still. */
    const point = (keys: string | undefined, clientX: number) =>
      act(async () => {
        const done = user.pointer({ ...(keys && { keys }), target, coords: { clientX } });
        await vi.advanceTimersByTimeAsync(10);
        await done;
      });

    await point("[MouseLeft>]", 500);
    const widths = new Set<string>();
    for (let x = 502; x <= 700; x += 2) {
      await point(undefined, x);
      widths.add(terminal("1").style.width);
    }
    expect(widths.size).toBeGreaterThan(10);
    expect(onChange).not.toHaveBeenCalled();
    await point("[/MouseLeft]", 700);
    widths.add(terminal("1").style.width);

    expect(widths.size).toBeLessThanOrEqual(20);
    expect(terminal("1")).toHaveStyle({ width: "70%" });
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ ...TWO, sizes: [0.7, expect.closeTo(0.3)] });
  });

  it("stops the squeezed pane at 10 percent of its split, and keeps it on the page (MBI-TC-027)", async () => {
    renderLayout(THREE);
    const target = separator("horizontal");
    await userEvent.pointer([
      { keys: "[MouseLeft>]", target, coords: { clientY: 250 } },
      { target, coords: { clientY: -4000 } },
      { keys: "[/MouseLeft]", target, coords: { clientY: -4000 } },
    ]);
    expect(target).toHaveAttribute("aria-valuenow", "10");
    expect(terminal("2")).toHaveStyle({ height: "10%" });
    expect(screen.getByRole("button", { name: "Pane menu for Terminal 2" })).toBeInTheDocument();
  });

  it("ends a drag when another session takes the place of the split", async () => {
    const onChange = vi.fn();
    const layout = (root: SplitNode) => (
      <SplitLayout
        root={root}
        sessions={SESSIONS}
        activeSessionId="1"
        onChange={onChange}
        tornOff={new Set()}
        onSplit={vi.fn()}
        onTearOff={undefined}
        onToTab={vi.fn()}
        renderSession={() => null}
      />
    );
    const user = userEvent.setup();
    const { rerender } = renderWithProviders(layout(TWO));
    await user.pointer([
      { keys: "[MouseLeft>]", target: separator("vertical"), coords: { clientX: 500 } },
      { target: separator("vertical"), coords: { clientX: 700 } },
    ]);
    expect(separator("vertical")).toHaveAttribute("aria-valuenow", "70");

    rerender(layout(pane("3")));
    rerender(layout(TWO));
    expect(separator("vertical")).toHaveAttribute("aria-valuenow", "50");
    await user.pointer([
      { target: separator("vertical"), coords: { clientX: 800 } },
      { keys: "[/MouseLeft]", target: separator("vertical"), coords: { clientX: 800 } },
    ]);
    expect(separator("vertical")).toHaveAttribute("aria-valuenow", "50");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("moves nothing on a click, and leaves the focus in the terminal", async () => {
    const { onChange } = renderLayout(TWO);
    screen.getByLabelText("Input 1").focus();
    await userEvent.click(separator("vertical"));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Input 1")).toHaveFocus();
  });
});

describe("SplitLayout: pane menu", () => {
  it("offers the four splits, Tear off and To tab, and has no axe finding", async () => {
    const { onSplit, onTearOff, onToTab } = renderLayout(TWO);
    const open = () =>
      userEvent.click(screen.getByRole("button", { name: "Pane menu for Terminal 2" }));

    await open();
    const menu = screen.getByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Split left", "Split right", "Split up", "Split down", "Tear off", "To tab"]);
    expectNoAxeFindings(await axe(menu));

    await userEvent.click(screen.getByRole("menuitem", { name: "Split up" }));
    expect(onSplit).toHaveBeenCalledExactlyOnceWith("2", "up");
    await open();
    await userEvent.click(screen.getByRole("menuitem", { name: "Tear off" }));
    expect(onTearOff).toHaveBeenCalledExactlyOnceWith("2");
    await open();
    await userEvent.click(screen.getByRole("menuitem", { name: "To tab" }));
    expect(onToTab).toHaveBeenCalledExactlyOnceWith("2");
  });

  it("has no Tear off in a browser, which has no windows of the app", async () => {
    renderLayout(TWO, { inBrowser: true });
    await userEvent.click(screen.getByRole("button", { name: "Pane menu for Terminal 2" }));
    expect(screen.getByRole("menuitem", { name: "Tear off" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("has no separator beside the pane of a torn-off terminal, and keeps each other one", () => {
    renderLayout(THREE, { tornOff: ["3"] });
    expect(
      screen
        .getAllByRole("separator", { name: "Resize panes" })
        .map((line) => line.getAttribute("aria-orientation")),
    ).toEqual(["vertical"]);
    expect(terminal("3")).toHaveStyle({ top: "50%", height: "50%" });
  });

  it("has no To tab for the only pane, and no menu for a session that is in no pane", async () => {
    renderLayout(pane("1"));
    expect(screen.queryByRole("button", { name: "Pane menu for Terminal 2" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Pane menu for Terminal 1" }));
    expect(screen.getByRole("menuitem", { name: "To tab" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });
});
