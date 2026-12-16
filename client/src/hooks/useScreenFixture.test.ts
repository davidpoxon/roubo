// @vitest-environment jsdom
// The fixture of a screen of the Delivery tab (DCB-WU-028): the screen that
// `delivery-state` names, and the state of its read.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement, type ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  parseScreenFixture,
  screenFixtureView,
  type ScreenFixtureResponse,
} from "@roubo/shared/delivery-v3/screen-fixture";
import * as api from "../lib/api";
import { ApiError } from "../lib/api";
import { makeQueryClient } from "../test/renderWithProviders";
import { screenFixtureStateOf, screenOf, useScreenFixture } from "./useScreenFixture";

vi.mock("../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/api")>()),
  fetchScreenFixture: vi.fn(),
}));

const here = path.dirname(fileURLToPath(import.meta.url));
const SCREENS = path.resolve(here, "../../../shared/delivery-v3/fixtures/screens");

function responseOf(screen: string): ScreenFixtureResponse {
  const parsed = parseScreenFixture(
    JSON.parse(fs.readFileSync(path.join(SCREENS, `${screen}.json`), "utf8")),
  );
  if (!parsed.ok) throw new Error(parsed.error);
  return { screen, found: true, fixture: parsed.fixture, view: screenFixtureView(parsed.fixture) };
}

function renderAt(url: string) {
  const client = makeQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(
      QueryClientProvider,
      { client },
      createElement(MemoryRouter, { initialEntries: [url] }, children),
    );
  return renderHook(() => useScreenFixture(), { wrapper });
}

beforeEach(() => {
  vi.mocked(api.fetchScreenFixture).mockReset();
});

describe("DCB-WU-028 the screen of delivery-state", () => {
  it("dcb_wu_028_reads_the_screen_from_delivery_state", () => {
    expect(screenOf(new URLSearchParams("delivery-state=unit"))).toBe("unit");
    expect(screenOf(new URLSearchParams("delivery-state="))).toBeNull();
    expect(screenOf(new URLSearchParams("tab=delivery"))).toBeNull();
  });
});

describe("DCB-WU-028 the state of the read of a fixture", () => {
  it("dcb_wu_028_is_off_with_no_screen", () => {
    expect(screenFixtureStateOf(null, { isPending: true, error: null })).toEqual({ state: "off" });
  });

  it("dcb_wu_028_is_pending_until_the_read_answers", () => {
    expect(screenFixtureStateOf("delivery", { isPending: true, error: null })).toEqual({
      state: "pending",
      screen: "delivery",
    });
  });

  it("dcb_wu_028_is_found_with_the_view_of_the_fixture", () => {
    const data = responseOf("delivery");
    const state = screenFixtureStateOf("delivery", { isPending: false, error: null, data });
    expect(state).toMatchObject({ state: "found", screen: "delivery" });
    if (state.state === "found") expect(state.view.contract).toBe("v3");
  });

  it("dcb_wu_028_is_missing_when_no_fixture_file_has_the_name", () => {
    expect(
      screenFixtureStateOf("approval", {
        isPending: false,
        error: null,
        data: { screen: "approval", found: false },
      }),
    ).toEqual({ state: "missing", screen: "approval" });
  });

  it("dcb_wu_028_is_off_when_the_server_registered_no_fixture_bench", () => {
    expect(
      screenFixtureStateOf("delivery", {
        isPending: false,
        error: new ApiError("Not Found", 404),
      }),
    ).toEqual({ state: "off" });
  });

  it("dcb_wu_028_is_invalid_when_the_fixture_cannot_be_read", () => {
    expect(
      screenFixtureStateOf("bad", {
        isPending: false,
        error: new ApiError("The fixture of the screen bad is invalid", 500, "INVALID_FIXTURE"),
      }),
    ).toEqual({
      state: "invalid",
      screen: "bad",
      error: "The fixture of the screen bad is invalid",
    });
  });
});

describe("DCB-WU-028 useScreenFixture", () => {
  it("dcb_wu_028_reads_the_fixture_of_the_screen_of_the_path", async () => {
    vi.mocked(api.fetchScreenFixture).mockResolvedValue(responseOf("version"));
    const { result } = renderAt("/projects/demo/benches/fixture?delivery-state=version");
    await waitFor(() => expect(result.current.state).toBe("found"));
    expect(api.fetchScreenFixture).toHaveBeenCalledWith("version");
    if (result.current.state === "found") {
      expect(result.current.view).toEqual({
        contract: "unknown",
        found: "4.0.0",
        supported: [1, 3],
      });
    }
  });

  it("dcb_wu_028_reads_nothing_without_delivery_state", () => {
    const { result } = renderAt("/projects/demo/benches/fixture");
    expect(result.current).toEqual({ state: "off" });
    expect(api.fetchScreenFixture).not.toHaveBeenCalled();
  });

  it("dcb_wu_028_is_off_when_the_server_answers_404", async () => {
    vi.mocked(api.fetchScreenFixture).mockRejectedValue(new ApiError("Not Found", 404));
    const { result } = renderAt("/projects/demo/benches/fixture?delivery-state=delivery");
    expect(result.current).toEqual({ state: "pending", screen: "delivery" });
    await waitFor(() => expect(result.current).toEqual({ state: "off" }));
  });
});
