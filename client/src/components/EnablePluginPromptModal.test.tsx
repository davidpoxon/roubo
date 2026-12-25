import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { makeQueryClient, renderWithProviders } from "../test/renderWithProviders";
import EnablePluginPromptModal from "./EnablePluginPromptModal";
import { axe } from "vitest-axe";
import { expectNoAxeFindings } from "../test/axe";
import { refusal, server } from "../test/fake-server";

// The shared useEnablePlugin hook routes failures through a global toast in
// addition to surfacing them to the caller. Stub the toast context so the hook
// can render outside a ToastProvider; we assert inline-error behaviour below.
vi.mock("../hooks/useToast", () => ({
  useToast: () => ({ addToast: vi.fn() }),
}));

function renderModal(
  overrides: Partial<React.ComponentProps<typeof EnablePluginPromptModal>> = {},
) {
  const props: React.ComponentProps<typeof EnablePluginPromptModal> = {
    pluginId: "github-com",
    pluginName: "GitHub.com",
    onCancel: vi.fn(),
    onEnabled: vi.fn(),
    ...overrides,
  };
  return { ...renderWithProviders(<EnablePluginPromptModal {...props} />), props };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("EnablePluginPromptModal", () => {
  it("renders the prompt with the plugin name and id (IP-TC-120)", () => {
    renderModal();
    expect(
      screen.getByRole("heading", { name: /Enable GitHub\.com to load this project\?/i }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("enable-plugin-modal")).toBeInTheDocument();
    expect(screen.getByTestId("enable-plugin-cancel")).toBeInTheDocument();
    expect(screen.getByTestId("enable-plugin-confirm")).toBeInTheDocument();
  });

  // The keys of the dialog, in part. The browser journey of IP-TC-152 has them all
  // (e2e/e2e-flow/enable-plugin-greenfield.spec.ts).
  it("focuses the primary confirm button on open", () => {
    renderModal();
    expect(screen.getByTestId("enable-plugin-confirm")).toHaveFocus();
  });

  it("Enter on the focused primary button confirms", async () => {
    const user = userEvent.setup();
    server.answer("POST /plugins/:pluginId/enable");
    const onEnabled = vi.fn();
    renderModal({ onEnabled });

    expect(screen.getByTestId("enable-plugin-confirm")).toHaveFocus();
    await user.keyboard("{Enter}");

    expect(server.requests("POST /plugins/:pluginId/enable")).toEqual([
      { path: "/plugins/github-com/enable" },
    ]);
    await waitFor(() => expect(onEnabled).toHaveBeenCalled());
  });

  it("Esc cancels without calling the enable RPC (IP-TC-121)", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    renderModal({ onCancel });

    await user.keyboard("{Escape}");

    expect(onCancel).toHaveBeenCalled();
    expect(server.requests("POST /plugins/:pluginId/enable")).toEqual([]);
  });

  it("Cancel click triggers onCancel and does not call enable (IP-TC-121)", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    renderModal({ onCancel });

    await user.click(screen.getByTestId("enable-plugin-cancel"));

    expect(onCancel).toHaveBeenCalled();
    expect(server.requests("POST /plugins/:pluginId/enable")).toEqual([]);
  });

  it("calls enablePlugin on confirm and signals onEnabled on success", async () => {
    const user = userEvent.setup();
    server.answer("POST /plugins/:pluginId/enable");
    const onEnabled = vi.fn();
    renderModal({ onEnabled });

    await user.click(screen.getByTestId("enable-plugin-confirm"));

    await waitFor(() =>
      expect(server.requests("POST /plugins/:pluginId/enable")).toEqual([
        { path: "/plugins/github-com/enable" },
      ]),
    );
    await waitFor(() => expect(onEnabled).toHaveBeenCalled());
  });

  it("makes the cut list of each project load again after the enable (#1869, #1873)", async () => {
    const user = userEvent.setup();
    server.answer("POST /plugins/:pluginId/enable");
    const queryClient = makeQueryClient();
    // The cut list ran while the plugin was disabled, and holds that result.
    // The plugin is the same for each project, so each project is refreshed.
    const integration = ["project-integration", "proj-1"];
    const cutList = ["issues", "proj-1", {}, null, undefined, null, null];
    const otherProject = ["issues", "proj-2", {}, null, undefined, null, null];
    for (const key of [integration, cutList, otherProject]) {
      queryClient.setQueryData(key, { items: [] });
    }
    const onEnabled = vi.fn();
    renderWithProviders(
      <EnablePluginPromptModal
        pluginId="github-com"
        pluginName="GitHub.com"
        onCancel={vi.fn()}
        onEnabled={onEnabled}
      />,
      { queryClient },
    );

    await user.click(screen.getByTestId("enable-plugin-confirm"));

    await waitFor(() => expect(onEnabled).toHaveBeenCalled());
    expect(queryClient.getQueryState(integration)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(cutList)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(otherProject)?.isInvalidated).toBe(true);
  });

  it("displays an inline error on enable failure and keeps the modal open (IP-TC-154)", async () => {
    const user = userEvent.setup();
    server.answer(
      "POST /plugins/:pluginId/enable",
      refusal(409, { error: "plugin process refused to start" }),
    );
    const onEnabled = vi.fn();
    const onCancel = vi.fn();
    renderModal({ onEnabled, onCancel });

    await user.click(screen.getByTestId("enable-plugin-confirm"));

    const errorBlock = await screen.findByTestId("enable-plugin-error");
    expect(errorBlock).toHaveTextContent(/plugin process refused to start/);
    expect(onEnabled).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    // Modal is still mounted with its buttons available for retry.
    expect(screen.getByTestId("enable-plugin-modal")).toBeInTheDocument();
    expect(screen.getByTestId("enable-plugin-confirm")).toBeEnabled();
  });

  // #1889: the new status of the plugin would close the prompt over its error.
  it("refreshes the integration after a failure only when the user closes it", async () => {
    const user = userEvent.setup();
    server.answer("POST /plugins/:pluginId/enable", refusal(409, { error: "does not start" }));
    const queryClient = makeQueryClient();
    const integration = ["project-integration", "proj-1"];
    queryClient.setQueryData(integration, {});
    const isRefreshed = () => queryClient.getQueryState(integration)?.isInvalidated;
    renderWithProviders(
      <EnablePluginPromptModal
        pluginId="github-com"
        pluginName="GitHub.com"
        onCancel={vi.fn()}
        onEnabled={vi.fn()}
      />,
      { queryClient },
    );

    await user.click(screen.getByRole("button", { name: "Enable and load project" }));
    await screen.findByText("does not start");
    expect(isRefreshed()).toBe(false);

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(isRefreshed()).toBe(true);
  });

  it("clears any prior error when the user retries", async () => {
    const user = userEvent.setup();
    server.answer(
      "POST /plugins/:pluginId/enable",
      refusal(409, { error: "first failure" }),
      undefined,
    );
    const onEnabled = vi.fn();
    renderModal({ onEnabled });

    await user.click(screen.getByTestId("enable-plugin-confirm"));
    await screen.findByTestId("enable-plugin-error");

    await user.click(screen.getByTestId("enable-plugin-confirm"));
    await waitFor(() => expect(onEnabled).toHaveBeenCalled());
    expect(screen.queryByTestId("enable-plugin-error")).toBeNull();
  });

  // #985 / #902: React Aria omits aria-modal and strips the prop, so the
  // shared stampAriaModal ref is what makes the modality explicit to AT.
  it("stamps aria-modal on the dialog", () => {
    renderModal();
    expect(screen.getByRole("dialog")).toHaveAttribute("aria-modal", "true");
  });
});

// WCAG 2.1 AA: the Enable-plugin prompt modal must pass an axe-core
// scan. We render the idle state (initial focus on the Enable confirm button)
// and the error state (after a failed enable attempt surfaces the inline
// error banner), since these are the two visually distinct trees the user can
// encounter. The pending state shares markup with idle except for a disabled
// Enable button, so it's covered by the idle scan.
describe("EnablePluginPromptModal: axe-core (WCAG 2.1 AA)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("has no axe violations in the idle state", async () => {
    const { baseElement } = renderWithProviders(
      <EnablePluginPromptModal
        pluginId="github-com"
        pluginName="GitHub.com"
        onCancel={() => {}}
        onEnabled={() => {}}
      />,
    );
    // React Aria's Modal portals outside the render container; scan the full
    // document body so the dialog markup is included.
    const results = await axe(baseElement);
    expectNoAxeFindings(results);
  });

  it("has no axe violations in the inline-error state", async () => {
    server.answer(
      "POST /plugins/:pluginId/enable",
      refusal(409, { error: "plugin process refused to start" }),
    );
    const user = userEvent.setup();
    const { baseElement, getByTestId } = renderWithProviders(
      <EnablePluginPromptModal
        pluginId="github-com"
        pluginName="GitHub.com"
        onCancel={() => {}}
        onEnabled={() => {}}
      />,
    );

    await user.click(getByTestId("enable-plugin-confirm"));
    await waitFor(() => {
      expect(getByTestId("enable-plugin-error")).toBeInTheDocument();
    });

    const results = await axe(baseElement);
    expectNoAxeFindings(results);
  });
});
