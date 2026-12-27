// The note on a record of the old kernel that is not complete (DCP-TC-091):
// what it says, and the set-up of a new delivery behind its button.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";
import type { Bench } from "@roubo/shared";
import { server } from "../../test/fake-server";
import { renderWithProviders } from "../../test/renderWithProviders";
import { makeSettings } from "../../test/settings";
import OldRecordNote from "./OldRecordNote";

const bench = {
  id: 4,
  projectId: "demo",
  variant: "specbench",
  focusedSpecPath: "/repos/demo/.specifications/demo-spec",
} as Bench;

function renderNote() {
  return renderWithProviders(
    <MemoryRouter initialEntries={["/projects/demo/benches/4"]}>
      <Routes>
        <Route path="/projects/demo/benches/4" element={<OldRecordNote bench={bench} />} />
        <Route path="/projects/demo/benches/:benchId" element={<p>the new bench</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  server.answer("GET /projects/:projectId/testbench/specs", {
    specs: [
      {
        slug: "demo-spec",
        path: "/repos/demo/.specifications/demo-spec/test-cases.json",
        caseCount: 3,
        lifecycle: { archived: false, reason: null, supersededBy: null, recordError: null },
      },
    ],
    invalid: [],
  } as never);
  server.answer("GET /projects/:projectId/specbench/specs/:slug/summary", {
    slug: "demo-spec",
    units: 9,
    gates: 1,
  } as never);
  server.answer("GET /agents", { agents: [] });
  server.answer("GET /projects/:projectId/agents", { agents: [], orphanedOverrides: [] });
  server.answer("GET /settings", makeSettings());
});

describe("the note on a record of the old kernel", () => {
  it("DCP-TC-091 says that no kernel can continue the delivery and that a new one seats the merged units, as a neutral note", () => {
    renderNote();
    const note = screen.getByRole("note");
    expect(note).toHaveTextContent("The old kernel is gone, so no kernel can continue");
    expect(note).toHaveTextContent("Set up a new delivery: it seats the units that merged.");
    expect(note.outerHTML).not.toContain("danger");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("DCP-TC-091 opens the set-up dialog on the spec of the bench, with no choice of a kernel", async () => {
    renderNote();
    await userEvent.click(screen.getByRole("button", { name: "Set up a new delivery" }));
    const dialog = await screen.findByRole("dialog", { name: "Set up Spec Bench" });
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Confirm" })).toBeEnabled(),
    );
    expect(within(dialog).getByRole("button", { name: /Specification/ })).toHaveTextContent(
      "demo-spec",
    );
    expect(dialog).not.toHaveTextContent(/kernel/i);
  });

  it("creates a Spec Bench on confirm and opens it", async () => {
    let sent: unknown;
    server.answer("POST /projects/:projectId/benches", ({ body }) => {
      sent = body;
      return { id: 5, projectId: "demo" } as never;
    });
    renderNote();
    await userEvent.click(screen.getByRole("button", { name: "Set up a new delivery" }));
    const confirm = await screen.findByRole("button", { name: "Confirm" });
    await waitFor(() => expect(confirm).toBeEnabled());
    await userEvent.click(confirm);
    expect(await screen.findByText("the new bench")).toBeInTheDocument();
    expect(sent).toMatchObject({
      variant: "specbench",
      focusedSpecPath: "/repos/demo/.specifications/demo-spec",
      delivery: { mode: "launch" },
    });
  });

  it("confirms no second bench when the dialog is closed while the first is created", async () => {
    server.answer("POST /projects/:projectId/benches", () => new Promise<never>(() => {}));
    renderNote();
    await userEvent.click(screen.getByRole("button", { name: "Set up a new delivery" }));
    const confirm = await screen.findByRole("button", { name: "Confirm" });
    await waitFor(() => expect(confirm).toBeEnabled());
    await userEvent.click(confirm);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await userEvent.click(screen.getByRole("button", { name: "Set up a new delivery" }));
    const dialog = await screen.findByRole("dialog", { name: "Set up Spec Bench" });
    expect(within(dialog).getByRole("button", { name: /Confirm/ })).toBeDisabled();
    expect(server.requests("POST /projects/:projectId/benches")).toHaveLength(1);
  });
});
