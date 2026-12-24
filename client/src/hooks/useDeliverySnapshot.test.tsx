import { describe, it, expect, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { type DeliveryEvent } from "@roubo/shared/delivery-observation-contract";
import { foldDelivery } from "@roubo/shared/delivery-reducer";
import { useDeliverySnapshot } from "./useDeliverySnapshot";
import { fourUnitRecord } from "../test/delivery-fixtures";
import { deliveryEvent } from "../../../shared/test/delivery";

describe("useDeliverySnapshot", () => {
  it("returns the fold of the record and events it is given, with the age from now", () => {
    const rec = fourUnitRecord();
    const events = [deliveryEvent(8, "unit.changed", { status: "done" }, "A")];
    const now = Date.parse("2026-10-16T09:31:00Z");
    const { result } = renderHook(() => useDeliverySnapshot({ record: rec, events }, { now }));
    expect(result.current.seq).toBe(8);
    expect(result.current.unitsById.A.status).toBe("done");
    expect(result.current.staleness.ageMs).toBe(60_000);
    expect(result.current).toEqual(foldDelivery({ record: rec, events, now }));
  });

  it("calls onGap when the fold stops at a seq hole, and not otherwise", () => {
    const rec = fourUnitRecord();
    const onGap = vi.fn();
    const { result, rerender } = renderHook(
      ({ events }: { events: DeliveryEvent[] }) =>
        useDeliverySnapshot({ record: rec, events }, { onGap }),
      { initialProps: { events: [deliveryEvent(8, "unit.changed", { status: "done" }, "A")] } },
    );
    expect(onGap).not.toHaveBeenCalled();
    rerender({
      events: [
        deliveryEvent(8, "unit.changed", { status: "done" }, "A"),
        deliveryEvent(10, "unit.changed", { status: "running" }, "B"),
      ],
    });
    expect(result.current.gap).toEqual({ expected: 9, got: 10 });
    expect(onGap).toHaveBeenCalledTimes(1);
    expect(onGap).toHaveBeenCalledWith({ expected: 9, got: 10 }, result.current);
  });

  it("re-folds one step when the event list grows, reusing the untouched groups", () => {
    const rec = fourUnitRecord();
    const first = [deliveryEvent(8, "unit.changed", { status: "done" }, "A")];
    const { result, rerender } = renderHook(
      ({ events }: { events: DeliveryEvent[] }) => useDeliverySnapshot({ record: rec, events }),
      { initialProps: { events: first } },
    );
    const one = result.current;
    const second = [...first, deliveryEvent(9, "budget.changed", { spent_usd: 1 })];
    rerender({ events: second });
    expect(result.current.seq).toBe(9);
    expect(result.current.unitsById).toBe(one.unitsById);
    expect(result.current).toEqual(foldDelivery({ record: rec, events: second }));
  });
});
