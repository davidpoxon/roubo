import { afterEach, beforeEach, describe, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { axe } from "vitest-axe";
import { QueryClientProvider } from "@tanstack/react-query";
import type { Bench } from "@roubo/shared";
import { expectNoAxeFindings } from "../../test/axe";
import { makeQueryClient } from "../../test/renderWithProviders";
import { server } from "../../test/fake-server";

beforeEach(() => {
  server.answer("GET /projects/:projectId/benches/:benchId/terminals", [
    {
      id: "s-1",
      benchKey: "demo:3",
      label: "agent",
      createdAt: "2026-10-16T09:01:00Z",
      status: "live",
    },
  ]);
  server.answer("GET /projects/:projectId/benches/:benchId/delivery/spec-summary", {
    slug: "fixture-spec",
    units: 4,
    gates: 1,
  });
});
import DeliveryStartup from "./DeliveryStartup";

const bench = {
  id: 3,
  projectId: "demo",
  status: "active",
  variant: "specbench",
  focusedSpecPath: "/repos/demo/.specifications/fixture-spec",
  deliveryBindMode: "launch",
  deliverySessionId: "s-1",
  createdAt: "2026-10-16T09:00:00Z",
  notifications: [
    {
      id: "n-1",
      type: "agent-waiting",
      priority: "action-needed",
      sourceSessionId: "s-1",
      createdAt: "2026-10-16T09:02:00Z",
    },
  ],
} as unknown as Bench;

afterEach(() => {
  cleanup();
});

describe("DeliveryStartup", () => {
  it("has no WCAG 2.1 AA finding while it waits for the operator", async () => {
    const { container } = render(
      <QueryClientProvider client={makeQueryClient()}>
        <main>
          <DeliveryStartup bench={bench} onOpenTerminal={vi.fn()} />
        </main>
      </QueryClientProvider>,
    );
    await screen.findByRole("button", { name: "Open the terminal" });
    await screen.findByTestId("delivery-startup-counts");
    expectNoAxeFindings(
      await axe(container, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      }),
    );
  });
});
