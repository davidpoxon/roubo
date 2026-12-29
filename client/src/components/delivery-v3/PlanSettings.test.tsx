// The settings of the record on the plan confirmation, read-only (DCB-TC-132).
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import PlanSettings from "./PlanSettings";

const SETTINGS = {
  open_cap: 5,
  round_limit: 3,
  branch_prefix: "delivery/dcb/",
  tracker: "github",
  tracker_key_field: "number",
  allow_api_key: false,
};

describe("DCB-TC-132: the settings read-only", () => {
  it("test_dcb_tc_132_shows_the_open_cap_the_round_limit_the_prefix_the_tracker_and_the_api_key", () => {
    render(<PlanSettings settings={SETTINGS} />);
    expect(screen.getByTestId("plan-setting-open-cap").textContent).toBe("5 layers");
    expect(screen.getByTestId("plan-setting-round-limit").textContent).toBe("3 rounds");
    expect(screen.getByTestId("plan-setting-branch-prefix").textContent).toBe("delivery/dcb/");
    expect(screen.getByTestId("plan-setting-tracker").textContent).toBe("GitHub");
    expect(screen.getByTestId("plan-setting-api-key").textContent).toBe("API key: not allowed");
  });

  it("test_dcb_tc_132_has_no_input_for_a_setting", () => {
    render(<PlanSettings settings={SETTINGS} />);
    expect(document.querySelector("input, select, textarea, button")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("dcb_wu_009_names_no_cap_an_allowed_api_key_and_a_tracker_by_its_id", () => {
    render(
      <PlanSettings
        settings={{ ...SETTINGS, open_cap: 0, tracker: "linear", allow_api_key: true }}
      />,
    );
    expect(screen.getByTestId("plan-setting-open-cap").textContent).toBe("no cap");
    expect(screen.getByTestId("plan-setting-tracker").textContent).toBe("linear");
    expect(screen.getByTestId("plan-setting-api-key").textContent).toBe("API key: allowed");
  });

  it("says that auto mode has no open cap", () => {
    render(<PlanSettings settings={SETTINGS} unusedCap />);
    expect(screen.getByText("none in auto mode (5 layers in attended mode)")).toBeInTheDocument();
  });
});
