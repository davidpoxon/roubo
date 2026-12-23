// @vitest-environment jsdom
// The fixture of a screen of the Delivery tab (DCB-WU-028) is for development
// and tests. These tests are about the app that a user gets: with no
// `delivery-state`, or with a server that registered no fixture bench, the
// read is off and the bench page shows.
import { createElement, type ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../lib/api";
import { ApiError } from "../lib/api";
import { makeQueryClient } from "../test/renderWithProviders";
import { screenFixtureStateOf, useScreenFixture } from "./useScreenFixture";

vi.mock("../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/api")>()),
  fetchScreenFixture: vi.fn(),
}));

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

describe("DCB-WU-028 the state of the read of a fixture", () => {
  it("dcb_wu_028_is_off_with_no_screen", () => {
    expect(screenFixtureStateOf(null, { isPending: true, error: null })).toEqual({ state: "off" });
  });

  it("dcb_wu_028_is_off_when_the_server_registered_no_fixture_bench", () => {
    expect(
      screenFixtureStateOf("delivery", {
        isPending: false,
        error: new ApiError("Not Found", 404),
      }),
    ).toEqual({ state: "off" });
  });
});

describe("DCB-WU-028 useScreenFixture", () => {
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
