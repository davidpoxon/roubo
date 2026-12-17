// @vitest-environment jsdom
// The permission mode of the agents on the plan confirmation (DCB-TC-132,
// DCB-TC-133).
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { v3FixtureRecord } from "../../test/delivery-v3-fixture";
import PermissionMode from "./PermissionMode";

function host(patch: Partial<DeliveryV3Record["host"]>): DeliveryV3Record["host"] {
  return { ...v3FixtureRecord().host, ...patch };
}

describe("DCB-TC-132: the permission mode with its source", () => {
  it("test_dcb_tc_132_shows_accept_edits_from_the_option_of_init", () => {
    render(
      <PermissionMode
        host={host({ permission_mode: "acceptEdits", permission_mode_source: "option" })}
      />,
    );
    expect(screen.getByTestId("plan-permission-mode-value").textContent).toBe("acceptEdits");
    expect(screen.getByTestId("plan-permission-mode-source").textContent).toBe(
      "from the option of init",
    );
  });

  it("test_dcb_tc_132_shows_the_mode_with_no_source_when_the_record_names_none", () => {
    render(<PermissionMode host={host({ permission_mode: "acceptEdits" })} />);
    expect(screen.getByTestId("plan-permission-mode-value").textContent).toBe("acceptEdits");
    expect(screen.queryByTestId("plan-permission-mode-source")).toBeNull();
  });

  it("dcb_wu_009_says_so_when_the_record_names_no_mode", () => {
    render(<PermissionMode host={host({ permission_mode: null })} />);
    expect(screen.getByTestId("plan-permission-mode-value").textContent).toBe(
      "not named by the record",
    );
  });
});

describe("DCB-TC-133: the warning of the modes manual and dontAsk", () => {
  it.each(["manual", "dontAsk"])("test_dcb_tc_133_warns_with_the_mode_%s_as_text", (mode) => {
    render(<PermissionMode host={host({ permission_mode: mode })} />);
    const warning = screen.getByTestId("plan-permission-mode-warning");
    expect(warning.textContent).toContain("Each call that needs an approval is denied");
    expect(warning.textContent).toContain(mode);
  });

  it.each(["default", "acceptEdits", "auto"])("test_dcb_tc_133_shows_no_warning_for_%s", (mode) => {
    render(<PermissionMode host={host({ permission_mode: mode })} />);
    expect(screen.queryByTestId("plan-permission-mode-warning")).toBeNull();
  });
});
