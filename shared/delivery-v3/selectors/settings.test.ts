// The settings of a running delivery that Steer changes (DCB-WU-031,
// DCB-TC-134, DCB-TC-135).
import { describe, expect, it } from "vitest";
import type { DeliveryV3Settings } from "../contract";
import {
  NO_SETTING_ERROR,
  settingInputValue,
  settingsChange,
  settingsDraftOf,
  settingsSetErrors,
  settingsSetText,
} from "./settings";

const SETTINGS: DeliveryV3Settings = {
  open_cap: 5,
  round_limit: 3,
  branch_prefix: "delivery/demo",
  tracker: "github",
  tracker_key_field: "number",
  allow_api_key: false,
};

describe("DCB-TC-134: change the open cap of a running delivery", () => {
  it("test_dcb_tc_134_an_open_cap_of_6_gives_one_settings_set_with_open_cap_6_and_no_other_key", () => {
    const change = settingsChange({ ...settingsDraftOf(SETTINGS), open_cap: "6" }, SETTINGS);
    expect(change.errors).toEqual({});
    expect(change.request).toEqual({ kind: "settings.set", target: null, data: { open_cap: 6 } });
  });

  it("test_dcb_tc_134_the_fields_of_the_record_give_no_control", () => {
    expect(settingsDraftOf(SETTINGS)).toEqual({ open_cap: "5", round_limit: "3" });
    expect(settingsChange(settingsDraftOf(SETTINGS), SETTINGS).request).toBeNull();
  });

  it("dcb_wu_031_a_change_of_both_settings_sends_both", () => {
    const change = settingsChange({ open_cap: " 7 ", round_limit: "4" }, SETTINGS);
    expect(change.request?.data).toEqual({ open_cap: 7, round_limit: 4 });
    expect(settingsSetText({ open_cap: 7, round_limit: 4 })).toBe("open cap 7, round limit 4");
  });
});

describe("DCB-TC-135: refuse an open cap below 0 and a round limit below 1", () => {
  it("test_dcb_tc_135_names_the_error_of_an_open_cap_of_minus_1_and_sends_nothing", () => {
    const change = settingsChange({ open_cap: "-1", round_limit: "3" }, SETTINGS);
    expect(change.errors).toEqual({ open_cap: "Open cap: 0 or more" });
    expect(change.request).toBeNull();
  });

  it("test_dcb_tc_135_names_the_error_of_a_round_limit_of_0_and_sends_nothing", () => {
    const change = settingsChange({ open_cap: "5", round_limit: "0" }, SETTINGS);
    expect(change.errors).toEqual({ round_limit: "Round limit: 1 or more" });
    expect(change.request).toBeNull();
  });

  it("test_dcb_tc_135_an_open_cap_of_0_gives_one_settings_set_with_open_cap_0", () => {
    expect(settingsChange({ open_cap: "0", round_limit: "3" }, SETTINGS).request).toEqual({
      kind: "settings.set",
      target: null,
      data: { open_cap: 0 },
    });
  });

  it.each([
    ["2.5", "Open cap: a whole number"],
    ["", "Open cap: a whole number"],
    ["six", "Open cap: a whole number"],
    ["99999999999999999999", "Open cap: a whole number"],
  ])("dcb_wu_031_an_open_cap_of_%j_is_an_error", (text, error) => {
    expect(settingsChange({ open_cap: text, round_limit: "3" }, SETTINGS).errors).toEqual({
      open_cap: error,
    });
  });

  it("test_dcb_tc_135_the_data_of_the_route_names_each_error", () => {
    expect(settingsSetErrors({ open_cap: -1 })).toEqual(["Open cap: 0 or more"]);
    expect(settingsSetErrors({ round_limit: 0 })).toEqual(["Round limit: 1 or more"]);
    expect(settingsSetErrors({ open_cap: 2.5 })).toEqual(["Open cap: a whole number"]);
    expect(settingsSetErrors({ open_cap: "6" })).toEqual(["Open cap: a whole number"]);
    expect(settingsSetErrors({ round_limit: 1e20 })).toEqual(["Round limit: a whole number"]);
    expect(settingsSetErrors({ branch_prefix: "x/" })).toEqual([
      "A settings.set has no setting branch_prefix: it sets open_cap and round_limit",
    ]);
    expect(settingsSetErrors({})).toEqual([NO_SETTING_ERROR]);
    expect(settingsSetErrors({ open_cap: 0, round_limit: 1 })).toEqual([]);
  });

  it("dcb_wu_031_reads_the_number_of_a_field", () => {
    expect(settingInputValue(" 6 ")).toBe(6);
    expect(settingInputValue("-1")).toBe(-1);
    expect(Number.isNaN(settingInputValue("1e3"))).toBe(true);
  });
});
