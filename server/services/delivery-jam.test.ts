// The delivery-jam notification raised from accepted events (SB-FR-019).
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./notification.js", () => ({
  createNotification: vi.fn(),
  dismissByKey: vi.fn(() => false),
}));

import * as notification from "./notification.js";
import { makeBench } from "../test/fixtures.js";
import { applyDeliveryJamNotifications } from "./delivery-jam.js";
import { deliveryEvent } from "../../shared/test/delivery.js";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("applyDeliveryJamNotifications", () => {
  it("SB-TC-047: raises a delivery-jam keyed by the unit for each status word that reads as jammed", () => {
    const bench = makeBench();
    applyDeliveryJamNotifications(bench, [
      deliveryEvent(8, "unit.changed", { status: "jammed" }, "B"),
      deliveryEvent(9, "unit.changed", { status: "blocked" }, "C"),
    ]);
    expect(vi.mocked(notification.createNotification).mock.calls).toEqual([
      [
        bench,
        "delivery-jam",
        undefined,
        { unitId: "B", status: "jammed" },
        undefined,
        undefined,
        "B",
      ],
      [
        bench,
        "delivery-jam",
        undefined,
        { unitId: "C", status: "blocked" },
        undefined,
        undefined,
        "C",
      ],
    ]);
    expect(notification.dismissByKey).not.toHaveBeenCalled();
  });

  it("SB-TC-047: dismisses the unit's delivery-jam when its status no longer reads as jammed", () => {
    const bench = makeBench();
    applyDeliveryJamNotifications(bench, [
      deliveryEvent(10, "unit.changed", { status: "running" }, "B"),
    ]);
    expect(notification.dismissByKey).toHaveBeenCalledWith(bench, "delivery-jam", "B");
    expect(notification.createNotification).not.toHaveBeenCalled();
  });

  it("takes only the last status a batch gives a unit", () => {
    const bench = makeBench();
    applyDeliveryJamNotifications(bench, [
      deliveryEvent(8, "unit.changed", { status: "jammed" }, "B"),
      deliveryEvent(9, "unit.changed", { status: "running" }, "B"),
    ]);
    expect(notification.createNotification).not.toHaveBeenCalled();
    expect(notification.dismissByKey).toHaveBeenCalledTimes(1);
  });

  it("ignores other event types, a unit.changed with no unit or no status, and the unknown unit.jammed", () => {
    const bench = makeBench();
    applyDeliveryJamNotifications(bench, [
      deliveryEvent(8, "unit.jammed", { status: "jammed" }, "B"),
      deliveryEvent(9, "unit.changed", { status: "jammed" }),
      deliveryEvent(10, "unit.changed", { title: "Second" }, "B"),
      deliveryEvent(11, "health.changed", { status: "blocked" }),
    ]);
    expect(notification.createNotification).not.toHaveBeenCalled();
    expect(notification.dismissByKey).not.toHaveBeenCalled();
  });
});
