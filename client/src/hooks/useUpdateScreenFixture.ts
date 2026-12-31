import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { UPDATE_STATE_PARAM, type UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import * as api from "../lib/api";

// One file for each screen. The build makes a chunk of each, which loads on demand only.
const FILES = import.meta.glob<UpdateScreenFixture>("../updates-fixtures/*.ts", {
  import: "default",
});

/**
 *   off      the address names no screen, or the server runs without ROUBO_E2E=1
 *   pending  the server has not answered yet
 *   missing  no fixture file has the name of the screen
 */
export type UpdateScreenFixtureRead =
  | { status: "off" | "pending" }
  | { status: "missing"; screen: string }
  | { status: "found"; fixture: UpdateScreenFixture };

/** The fixture of the screen that `update-state` names (`shared/update-screen-fixture.ts`). */
export function useUpdateScreenFixture(): UpdateScreenFixtureRead {
  const [params] = useSearchParams();
  const screen = params.get(UPDATE_STATE_PARAM);
  const { data, isError } = useQuery({
    queryKey: ["update-screen-fixture", screen],
    queryFn: async () => {
      // Only a server with ROUBO_E2E=1 has the fixture bench. Each other one answers 404.
      await api.fetchScreenFixture(screen ?? "");
      return (await FILES[`../updates-fixtures/${screen}.ts`]?.()) ?? null;
    },
    enabled: Boolean(screen),
    retry: false,
    staleTime: Infinity,
  });
  if (!screen || isError) return { status: "off" };
  if (data === undefined) return { status: "pending" };
  return data ? { status: "found", fixture: data } : { status: "missing", screen };
}
