// The views of a delivery on contract 3, the tab that shows one, and the
// screens of `shared/delivery-v3/fixtures/screens`. The records and their parts
// are in `shared/test/delivery.ts` and `shared/test/delivery-v3.ts`.
import type { QueryClient } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach } from "vitest";
import type { DeliveryV3Activity } from "@roubo/shared/delivery-v3/activity";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import {
  screenFixtureView,
  type ScreenFixtureResponse,
} from "@roubo/shared/delivery-v3/screen-fixture";
import type { DeliveryV3View, DeliveryView } from "@roubo/shared/delivery-v3/view";
import { deliveryV3Record } from "../../../shared/test/delivery";
import { DeliveryViewTab } from "../components/delivery-v3/DeliveryTabSwitch";
import ScreenFixtureBench from "../components/delivery-v3/ScreenFixtureBench";
import { screenFixtureBench } from "../components/delivery-v3/screen-fixture-bench";
import V3DeliveryTab from "../components/delivery-v3/V3DeliveryTab";
import { server } from "./fake-server";
import { renderWithProviders } from "./renderWithProviders";
import { screenFixture } from "../../../shared/test/delivery-v3";

const ACTIVITY = "GET /projects/:projectId/benches/:benchId/delivery/v3/activity";

// The tab reads the activity of its agents on its own while one runs. Each test of
// a file that imports this one starts with a kernel that tells none.
beforeEach(() => {
  server.answer(ACTIVITY, { activity: null });
});

/**
 * The view of `record` at the time of its last write, with no session. As the
 * server does, it has the controls of `history` that the kernel has not handled.
 */
export function v3View(
  record: DeliveryV3Record = deliveryV3Record(),
  { history = [], ...patch }: Partial<DeliveryV3View> = {},
): DeliveryV3View {
  return {
    contract: "v3",
    now: record.updated_at,
    record,
    controls: history.filter((control) => control.control_seq > record.controls.handled_seq),
    history,
    session: { id: null, state: "none", attention: null },
    ...patch,
  };
}

/** The Delivery tab of a bench on `view`, with no clock that counts on. */
export function v3Tab(
  view: DeliveryV3View,
  props: Partial<ComponentProps<typeof V3DeliveryTab>> = {},
) {
  return <V3DeliveryTab view={view} projectId="demo" benchId={4} countOn={false} {...props} />;
}

/** The element of `unit` on the page: the first one, or the one with `testId`. */
export function unitElement(unit: string, testId?: string): HTMLElement {
  const kind = testId === undefined ? "" : `[data-testid="${testId}"]`;
  const found = document.querySelector<HTMLElement>(`${kind}[data-unit="${unit}"]`);
  if (found === null) throw new Error(`no ${testId ?? "element"} of ${unit}`);
  return found;
}

/** Answer each read of the delivery with `view`, and of the activity of its agents with `activity`. */
export function serveDeliveryView(
  view: DeliveryView,
  activity: DeliveryV3Activity | null = null,
): void {
  server.answer("GET /projects/:projectId/benches/:benchId/delivery/view", view);
  server.answer(ACTIVITY, { activity });
}

/** Each control that the page sent. */
export function sentV3Controls() {
  return server
    .requests("POST /projects/:projectId/benches/:benchId/delivery/v3/controls")
    .map(({ body }) => body);
}

/** What the server answers for the screen fixture `name`. */
export function screenResponse(name: string): ScreenFixtureResponse {
  const fixture = screenFixture(name);
  return { screen: name, found: true, fixture, view: screenFixtureView(fixture) };
}

/** The Delivery tab of the screen fixture `name`. `props` can give another view. */
export function screenTab(
  name: string,
  props: Partial<ComponentProps<typeof DeliveryViewTab>> = {},
) {
  const fixture = screenFixture(name);
  return (
    <DeliveryViewTab
      view={screenFixtureView(fixture)}
      bench={screenFixtureBench(fixture)}
      shownActivity={fixture.activity}
      {...props}
    />
  );
}

/** Open the page of the fixture bench, on the screen `name` when one is given. */
export function openScreenBench(name?: string, queryClient?: QueryClient) {
  const query = name === undefined ? "" : `?delivery-state=${name}`;
  return renderWithProviders(
    <MemoryRouter initialEntries={[`/projects/demo/benches/fixture${query}`]}>
      <Routes>
        <Route
          path="/projects/:projectId/benches/:benchId"
          element={<ScreenFixtureBench fallback={<p data-testid="bench-page">bench page</p>} />}
        />
      </Routes>
    </MemoryRouter>,
    { queryClient },
  );
}
