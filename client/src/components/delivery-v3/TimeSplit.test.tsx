// The time split of a record of contract 3.2.0 (DCP-WU-003). DCP-TC-024 has its
// owning test in CostTime.test.tsx.
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { screenView } from "../../../../shared/test/delivery-v3";
import TimeSplit from "./TimeSplit";

it("gives no share to a time that is not known", () => {
  const { record, now } = screenView("time");
  render(
    <TimeSplit
      record={{ ...record, timings: { ...record.timings, idle_share: null } }}
      now={now}
    />,
  );
  const value = (term: string) => screen.getByText(term).nextElementSibling;
  expect(value("Active run time")).toHaveTextContent(/^not known$/);
  expect(value("Other waits")).toHaveTextContent(/^not known$/);
  expect(value("Wait for you")).toHaveTextContent(/^1 h 12 min36%$/);
});
