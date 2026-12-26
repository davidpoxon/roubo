// The forecast of the cost against the range of the confirmation (DCP-WU-003).
import { describe, expect, it } from "vitest";
import { selectCostForecast } from "./forecast";
import { screenView } from "../../test/delivery-v3.js";

describe("the forecast of the cost", () => {
  const running = () => screenView("run-time").record;

  it("adds what is left to the cost so far", () => {
    expect(selectCostForecast(running())).toEqual({
      totalText: "USD 33 to 52",
      confirmationText: "USD 31 to 68",
    });
  });

  it("is not known while the kernel gives no forecast", () => {
    const base = running();
    const without = { ...base, plan: { ...base.plan, forecast: null } };
    expect(selectCostForecast(without)?.totalText).toBe("not known");
  });

  it("is not known, and not zero, for a plan whose models have no price", () => {
    const base = running();
    const plan = { ...base.plan, est_cost_usd: 0, est_cost_usd_low: 0, est_cost_usd_high: 0 };
    const unpriced = { ...base, plan: { ...plan, unpriced_models: ["model-a"] } };
    expect(selectCostForecast(unpriced)?.totalText).toBe("not known");
  });

  it("shows a known forecast beside a total that the plan does not know", () => {
    const base = running();
    const total = { est_cost_usd: 0, est_cost_usd_low: null, est_cost_usd_high: null };
    const plan = { ...base.plan, ...total, unpriced_models: ["model-a"] };
    expect(selectCostForecast({ ...base, plan })).toEqual({
      totalText: "USD 33 to 52",
      confirmationText: "not known",
    });
  });

  it("leaves the forecast to the actual cost once the delivery is complete", () => {
    expect(selectCostForecast({ ...running(), phase: "complete" })).toEqual({
      totalText: null,
      confirmationText: "USD 31 to 68",
    });
  });

  it("measures no delivery that was wound down", () => {
    expect(selectCostForecast({ ...running(), phase: "wound_down" })).toBeNull();
  });
});
