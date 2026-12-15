import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { DELIVERY_STATE_PARAM, type ScreenFixture } from "@roubo/shared/delivery-v3/screen-fixture";
import type { DeliveryView } from "@roubo/shared/delivery-v3/view";
import * as api from "../lib/api";
import { ApiError } from "../lib/api";

// The fixture of a screen of the Delivery tab (DCB-WU-028). The bench page of
// /projects/demo/benches/fixture reads the screen from the query parameter
// `delivery-state`, and the server answers its fixture file while it has
// registered the fixture bench, which it does only with ROUBO_E2E=1.
//
//   off      no `delivery-state`, or a server with no fixture bench (it
//            answers 404): the page ignores the parameter and shows the bench
//            as it shows any other
//   pending  the fixture has not been read yet
//   missing  no fixture file has the name of the screen
//   invalid  the fixture file cannot be read, or the read failed
//   found    the fixture, and the view that the tab draws from it

export type ScreenFixtureState =
  | { state: "off" }
  | { state: "pending"; screen: string }
  | { state: "missing"; screen: string }
  | { state: "invalid"; screen: string; error: string }
  | { state: "found"; screen: string; fixture: ScreenFixture; view: DeliveryView };

export function screenFixtureQueryKey(screen: string) {
  return ["screen-fixture", screen] as const;
}

/** The screen that a query string names, or null when it names none. */
export function screenOf(params: URLSearchParams): string | null {
  const screen = params.get(DELIVERY_STATE_PARAM);
  return screen === null || screen === "" ? null : screen;
}

/** The state of the fixture of `screen`, from the state of its read. */
export function screenFixtureStateOf(
  screen: string | null,
  query: {
    isPending: boolean;
    error: Error | null;
    data?: Awaited<ReturnType<typeof api.fetchScreenFixture>> | undefined;
  },
): ScreenFixtureState {
  if (screen === null) return { state: "off" };
  if (query.data !== undefined) {
    const { data } = query;
    return data.found
      ? { state: "found", screen, fixture: data.fixture, view: data.view }
      : { state: "missing", screen };
  }
  if (query.error !== null) {
    // A server with no fixture bench passes the read on, and no route takes it.
    if (query.error instanceof ApiError && query.error.status === 404) return { state: "off" };
    return { state: "invalid", screen, error: query.error.message };
  }
  return { state: "pending", screen };
}

export function useScreenFixture(): ScreenFixtureState {
  const [params] = useSearchParams();
  const screen = screenOf(params);
  const query = useQuery({
    queryKey: screenFixtureQueryKey(screen ?? ""),
    queryFn: () => api.fetchScreenFixture(screen ?? ""),
    enabled: screen !== null,
    retry: false,
    // A fixture file changes only with a new build of the app.
    staleTime: Infinity,
  });
  return screenFixtureStateOf(screen, query);
}
