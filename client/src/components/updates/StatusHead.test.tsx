import { render, screen } from "@testing-library/react";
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
  it("names the version and the size of the build that Roubo downloads", () => {
    const wanted = {
      version: "0.6.2",
      kind: "stable",
      buildDate: "2026-12-29T09:00:00Z",
      size: 141_700_000,
    } as const;
    render(<StatusHead state={{ ...STATE, phase: "downloading", wanted }} onCheck={vi.fn()} />);
    expect(screen.getByRole("status")).toHaveTextContent(
      "downloading Roubo downloads 0.6.2 (142 MB).",
    );
  });

  it("says why a check failed, and lets the user check again", async () => {
    const onCheck = vi.fn();
    const error = { reason: "timeout", message: "No answer." } as const;
    render(<StatusHead state={{ ...STATE, error }} onCheck={onCheck} />);
    expect(screen.getByRole("status")).toHaveTextContent("check failed No good check yet.");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The feed host did not answer in 10 seconds. Roubo tries again within the hour.",
    );
    await userEvent.click(screen.getByRole("button", { name: "Check now" }));
    expect(onCheck).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["unreachable", "check failed", "Roubo could not reach the update feed"],
    ["bad-feed", "check failed", "Roubo could not read the update feed"],
    ["download-failed", "download failed", "Roubo could not download the update"],
  ] as const)("names the cause of the failure %s", (reason, label, title) => {
    const error = { reason, message: "The words of the updater." };
    render(<StatusHead state={{ ...STATE, error }} onCheck={vi.fn()} />);
    expect(screen.getByRole("status")).toHaveTextContent(label);
    expect(screen.getByRole("alert")).toHaveTextContent(
      `${title}The words of the updater. Roubo tries again within the hour.`,
    );
  });

  it("gives no time of a check that never succeeded while the next one runs", () => {
    render(<StatusHead state={{ ...STATE, phase: "checking" }} onCheck={vi.fn()} />);
    expect(screen.getByRole("status")).toHaveTextContent(
      /^checking Roubo reads the update feed\.$/,
    );
  });
});
