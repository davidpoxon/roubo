import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { UpdatesState } from "@roubo/shared/update-contracts";
import StatusHead from "./StatusHead";

const STATE: UpdatesState = {
  support: "full",
  running: { version: "0.6.1", kind: "stable", buildDate: "2026-12-21T09:00:00Z" },
  channel: "stable",
  phase: "failed",
  targets: [],
};

describe("StatusHead", () => {
  it("says why a check failed, and lets the user check again", async () => {
    const onCheck = vi.fn();
    const error = { reason: "timeout", message: "No answer." } as const;
    render(
      <StatusHead
        state={{ ...STATE, error }}
        onCheck={onCheck}
        onCancel={vi.fn()}
        onApply={vi.fn()}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("check failed No good check yet.");
    expect(
      screen.getByText(
        "The feed host did not answer in 10 seconds. Roubo tries again within the hour.",
      ),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Check now" }));
    expect(onCheck).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["unreachable", "check failed", "Roubo could not reach the update feed"],
    ["bad-feed", "check failed", "Roubo could not read the update feed"],
    ["download-failed", "download failed", "Roubo could not download the update"],
  ] as const)("names the cause of the failure %s", (reason, label, title) => {
    const error = { reason, message: "The words of the updater." };
    render(
      <StatusHead
        state={{ ...STATE, error }}
        onCheck={vi.fn()}
        onCancel={vi.fn()}
        onApply={vi.fn()}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(label);
    expect(screen.getByText(title)).toBeInTheDocument();
    expect(
      screen.getByText("The words of the updater. Roubo tries again within the hour."),
    ).toBeInTheDocument();
  });

  it("keeps the focus on Apply now while a check runs and after it failed", () => {
    const ready = {
      version: "0.6.2",
      kind: "stable",
      buildDate: "2026-12-29T09:00:00Z",
      size: 142_000_000,
    } as const;
    const headIn = (phase: UpdatesState["phase"]) => (
      <StatusHead
        state={{ ...STATE, phase, ready }}
        onCheck={vi.fn()}
        onCancel={vi.fn()}
        onApply={vi.fn()}
      />
    );
    const { rerender } = render(headIn("ready"));
    const button = screen.getByRole("button", { name: "Apply now" });
    act(() => button.focus());
    rerender(headIn("checking"));
    expect(button).toHaveFocus();
    rerender(headIn("failed"));
    expect(button).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent(
      "check failed No good check yet. 0.6.2 is downloaded. It applies at Apply now or when you quit.",
    );
  });

  it("says that a draft build runs, and that it is the newest one", () => {
    const running = {
      version: "0.6.2-rc.a1b2c3d",
      kind: "draft",
      buildDate: "2026-12-27T09:00:00Z",
    } as const;
    const state = { ...STATE, running, phase: "current", checkedAt: running.buildDate } as const;
    const { rerender } = render(
      <StatusHead
        state={{ ...state, channel: "edge" }}
        onCheck={vi.fn()}
        onCancel={vi.fn()}
        onApply={vi.fn()}
      />,
    );
    expect(screen.getByText("draft build")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/ You run the newest draft build\.$/);
    const later = { ...running, version: "0.6.2-rc.b2c3d4e", buildDate: "2026-12-28T09:00:00Z" };
    const target = { ...later, size: 142_000_000, drops: [], held: false, blocked: false };
    const others: UpdatesState[] = [
      state,
      { ...state, channel: "edge", running: STATE.running },
      { ...state, channel: "edge", targets: [target] },
    ];
    for (const other of others) {
      rerender(<StatusHead state={other} onCheck={vi.fn()} onCancel={vi.fn()} onApply={vi.fn()} />);
      expect(screen.getByRole("status")).not.toHaveTextContent("newest draft build");
    }
  });

  it("gives no time of a check that never succeeded while the next one runs", () => {
    render(
      <StatusHead
        state={{ ...STATE, phase: "checking" }}
        onCheck={vi.fn()}
        onCancel={vi.fn()}
        onApply={vi.fn()}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      /^checking Roubo reads the update feed\.$/,
    );
  });
});
