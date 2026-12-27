import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ToastProvider from "../../ToastProvider";

vi.mock("../../../hooks/usePlugins");
vi.mock("../../../hooks/useGlobalPluginIntegration", () => ({
  useGlobalPluginIntegration: vi.fn().mockReturnValue({
    data: undefined,
    isLoading: false,
    isError: false,
    error: null,
  }),
}));
// ErroredBanner (rendered by a PluginCard on errored status, #945) calls
// these marketplace mutation hooks unconditionally to drive its Reinstall
// affordance. Stub them so errored-plugin rows need no QueryClientProvider;
// these tests do not exercise the reinstall flow (ErroredBanner.test.tsx does).
// Stub-and-forget.
vi.mock("../../../hooks/useMarketplace", () => ({
  useMarketplaceUpdatePreview: () => ({ mutate: vi.fn(), isPending: false }),
  useMarketplaceInstallConfirm: () => ({ mutate: vi.fn(), isPending: false }),
  useMarketplaceInstallCancel: () => ({ mutate: vi.fn(), isPending: false }),
}));
import {
  usePlugins as _usePlugins,
  useDisablePlugin as _useDisable,
  useEnablePlugin as _useEnable,
  useRestartPlugin as _useRestart,
  useUninstallPlugin as _useUninstall,
  usePluginLogs as _usePluginLogs,
  useInstallPluginPreview as _useInstallPluginPreview,
  useInstallPluginConfirm as _useInstallPluginConfirm,
  useInstallPluginCancel as _useInstallPluginCancel,
  useOpportunisticRecheckOnMount as _useOpportunisticRecheckOnMount,
  useConnectionStatus as _useConnectionStatus,
  useConsentStatus as _useConsentStatus,
} from "../../../hooks/usePlugins";
import type { PluginRecord } from "@roubo/shared";
import PluginsTab from "./PluginsTab";
import {
  makeAgentRecord,
  makeGithubRecord as record,
  makePermissions,
} from "../../../../../shared/test/plugins";

const mockedUsePlugins = vi.mocked(_usePlugins);
const mockedEnable = vi.mocked(_useEnable);
const mockedDisable = vi.mocked(_useDisable);
const mockedRestart = vi.mocked(_useRestart);
const mockedUninstall = vi.mocked(_useUninstall);
const mockedLogs = vi.mocked(_usePluginLogs);
const mockedInstallPreview = vi.mocked(_useInstallPluginPreview);
const mockedInstallConfirm = vi.mocked(_useInstallPluginConfirm);
const mockedInstallCancel = vi.mocked(_useInstallPluginCancel);
const mockedRecheck = vi.mocked(_useOpportunisticRecheckOnMount);
const mockedConnectionStatus = vi.mocked(_useConnectionStatus);
const mockedConsentStatus = vi.mocked(_useConsentStatus);

beforeEach(() => {
  mockedEnable.mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
  } as unknown as ReturnType<typeof _useEnable>);
  mockedDisable.mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
  } as unknown as ReturnType<typeof _useDisable>);
  mockedRestart.mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
  } as unknown as ReturnType<typeof _useRestart>);
  mockedUninstall.mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
  } as unknown as ReturnType<typeof _useUninstall>);
  mockedLogs.mockReturnValue({
    data: { lines: [] },
    isLoading: false,
    isFetching: false,
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof _usePluginLogs>);
  mockedInstallPreview.mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
  } as unknown as ReturnType<typeof _useInstallPluginPreview>);
  mockedInstallConfirm.mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
  } as unknown as ReturnType<typeof _useInstallPluginConfirm>);
  mockedInstallCancel.mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
  } as unknown as ReturnType<typeof _useInstallPluginCancel>);
  mockedRecheck.mockClear();
  mockedConnectionStatus.mockReturnValue({
    data: undefined,
    isFetching: false,
  } as unknown as ReturnType<typeof _useConnectionStatus>);
  // Integration cards don't fetch consent; a no-data query keeps the consent
  // affordance hidden (#938).
  mockedConsentStatus.mockReturnValue({
    data: undefined,
  } as unknown as ReturnType<typeof _useConsentStatus>);
});

describe("PluginsTab (IP-TC-001, IP-TC-018)", () => {
  it("lists each installed plugin together, with the Install plugin CTA", () => {
    mockedUsePlugins.mockReturnValue({
      data: {
        hostApiVersion: "1.0.0",
        plugins: [
          record(),
          record({ id: "my-tool", source: "user", manifest: null, status: "disabled" }),
        ],
      },
      isLoading: false,
      error: null,
    } as unknown as ReturnType<typeof _usePlugins>);

    render(<PluginsTab />);

    expect(screen.getByText("Plugins")).toBeTruthy();
    const installBtn = screen.getByTestId("install-plugin");
    expect(installBtn).toBeEnabled();

    const list = screen.getByRole("region", { name: "Installed plugins" });
    expect(within(list).getByRole("heading", { name: "GitHub.com" })).toBeInTheDocument();
    expect(within(list).getByRole("heading", { name: "my-tool" })).toBeInTheDocument();
  });

  it("IP-WU-051 / IP-TC-114: card containers use CSS Grid auto-fit minmax(360px, 1fr)", () => {
    mockedUsePlugins.mockReturnValue({
      data: {
        hostApiVersion: "1.0.0",
        plugins: [
          record(),
          record({ id: "my-tool", source: "user", manifest: null, status: "disabled" }),
        ],
      },
      isLoading: false,
      error: null,
    } as unknown as ReturnType<typeof _usePlugins>);

    render(<PluginsTab />);

    const cards = screen.getAllByTestId("plugin-card");
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      const gridContainer = card.parentElement;
      if (!gridContainer) throw new Error("Plugin card has no parent grid container");
      expect(gridContainer.className).toContain("grid");
      expect(gridContainer.className).toContain("grid-cols-[repeat(auto-fit,minmax(360px,1fr))]");
      // Regression guard: ensure the inner container hasn't reverted to a vertical stack.
      expect(gridContainer.className).not.toContain("space-y-3");
    }
  });

  it("shows each plugin of one id once, also when another plugin goes", () => {
    const other = record({ id: "my-tool", manifest: null, source: "user" });
    const sameId = [
      record({ pluginDir: "/bundled/github-com" }),
      record({ pluginDir: "/user/github-com", source: "user" }),
      record({ pluginDir: "/user/github-com-copy", source: "user" }),
    ];
    const show = (plugins: PluginRecord[]) =>
      mockedUsePlugins.mockReturnValue({
        data: { hostApiVersion: "1.0.0", plugins },
        isLoading: false,
        error: null,
      } as unknown as ReturnType<typeof _usePlugins>);

    show([other, ...sameId]);
    const { rerender } = render(<PluginsTab />);
    show(sameId);
    rerender(<PluginsTab />);

    const names = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(names).toEqual(["Plugins", "GitHub.com", "GitHub.com", "GitHub.com"]);
  });

  it("says so when no plugin is installed", () => {
    mockedUsePlugins.mockReturnValue({
      data: { hostApiVersion: "1.0.0", plugins: [] },
      isLoading: false,
      error: null,
    } as unknown as ReturnType<typeof _usePlugins>);

    render(<PluginsTab />);
    expect(screen.getByText("No plugins installed yet.")).toBeInTheDocument();
  });

  it("shows a loader while loading", () => {
    mockedUsePlugins.mockReturnValue({
      data: undefined,
      isLoading: true,
      error: null,
    } as unknown as ReturnType<typeof _usePlugins>);

    render(<PluginsTab />);
    expect(screen.getByText("Loading plugins...")).toBeTruthy();
  });

  it("surfaces a fetch error", () => {
    mockedUsePlugins.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new Error("offline"),
    } as unknown as ReturnType<typeof _usePlugins>);

    render(<PluginsTab />);
    expect(screen.getByRole("alert").textContent).toContain("offline");
  });

  it("IP-WU-050 / IP-TC-111: opening the tab fires opportunistic re-check for enabled plugins only", () => {
    mockedUsePlugins.mockReturnValue({
      data: {
        hostApiVersion: "1.1.0",
        plugins: [
          record({ id: "github-com", status: "enabled" }),
          record({ id: "jira", source: "user", status: "enabled" }),
          record({ id: "ghe", source: "user", status: "disabled" }),
          record({ id: "broken", source: "user", status: "errored" }),
        ],
      },
      isLoading: false,
      error: null,
    } as unknown as ReturnType<typeof _usePlugins>);

    // The errored "broken" plugin renders an ErroredBanner, which reads the
    // toast context (#945), so this row needs a ToastProvider ancestor.
    render(
      <ToastProvider>
        <PluginsTab />
      </ToastProvider>,
    );

    // Disabled and errored plugins must be excluded: only "enabled" plugins
    // participate in opportunistic re-check (IP-FR-054 acceptance criterion).
    expect(mockedRecheck).toHaveBeenCalledWith(["github-com", "jira"]);
  });

  it("IP-WU-050: passes an empty list while the plugin list is still loading", () => {
    mockedUsePlugins.mockReturnValue({
      data: undefined,
      isLoading: true,
      error: null,
    } as unknown as ReturnType<typeof _usePlugins>);

    render(<PluginsTab />);

    expect(mockedRecheck).toHaveBeenCalledWith([]);
  });

  it("IP-WU-027 / IP-TC-046: Escape closes the Install dialog and restores focus to the Install button", async () => {
    const user = userEvent.setup();
    mockedUsePlugins.mockReturnValue({
      data: { hostApiVersion: "1.0.0", plugins: [record()] },
      isLoading: false,
      error: null,
    } as unknown as ReturnType<typeof _usePlugins>);

    render(
      <ToastProvider>
        <PluginsTab />
      </ToastProvider>,
    );

    const installBtn = screen.getByTestId("install-plugin");
    await user.click(installBtn);

    // Dialog opens with its semantic role and accessible name.
    expect(await screen.findByRole("dialog", { name: /install plugin/i })).toBeInTheDocument();

    await user.keyboard("{Escape}");

    // React Aria's DialogTrigger restores focus to the originating trigger
    // button (IP-TC-046). After the modal unmounts, the Install button regains
    // focus so the user can re-trigger or tab onward without losing context.
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: /install plugin/i })).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(installBtn).toHaveFocus();
    });
  });
});

describe("PluginsTab after a plugin install (HR-TC-044)", () => {
  it("HR-TC-044 offers the consent of a newly installed plugin with no instruction to restart", () => {
    mockedUsePlugins.mockReturnValue({
      data: {
        hostApiVersion: "1.0.0",
        plugins: [makeAgentRecord({ id: "my-agent", source: "user", status: "disabled" })],
      },
      isLoading: false,
      error: null,
    } as unknown as ReturnType<typeof _usePlugins>);
    mockedConsentStatus.mockReturnValue({
      data: { declared: makePermissions(), firstParty: false },
    } as unknown as ReturnType<typeof _useConsentStatus>);

    render(
      <ToastProvider>
        <PluginsTab />
      </ToastProvider>,
    );

    expect(screen.getByRole("button", { name: "Review permissions" })).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(
      /re-?(start|launch|open)\S* ((the|your|this) )?(roubo|app)\b/i,
    );
  });
});
