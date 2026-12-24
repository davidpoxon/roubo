import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Button, DialogTrigger } from "react-aria-components";
import { ApiError } from "../../../lib/api";
import ToastProvider from "../../ToastProvider";
import InputChangeNotices from "../../InputChangeNotices";
import { publishInputChanged } from "../../../lib/input-changed";

vi.mock("../../../hooks/usePlugins", () => ({
  useInstallPluginPreview: vi.fn(),
  useInstallPluginConfirm: vi.fn(),
  useInstallPluginCancel: vi.fn(),
}));

import InstallPluginDialog from "./InstallPluginDialog";
import { pasteInto } from "../../../test/fields";
import {
  makeInstallPreview,
  makeManifest,
  makePermissions,
  makePluginRecord,
} from "../../../../../shared/test/plugins";
import { mockInstallActions } from "../../../test/plugin-install";

const ECHO = makeManifest({
  id: "echo",
  name: "Echo",
  version: "1.2.3",
  permissions: makePermissions({
    network: { hosts: ["api.example.com/*"] },
    credentials: {
      slots: [{ slot: "token", scope: "read", description: "API token used to query issues" }],
    },
    filesystem: { paths: ["~/.config/echo"] },
  }),
});

function renderDialog(onClose = vi.fn()) {
  return render(
    <ToastProvider>
      <DialogTrigger
        isOpen
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <Button>Install plugin</Button>
        <InstallPluginDialog />
      </DialogTrigger>
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("source step", () => {
  it("renders the Git URL tab selected by default with the install button visible", () => {
    mockInstallActions();
    renderDialog();
    expect(screen.getByRole("dialog", { name: /install plugin/i })).toBeInTheDocument();
    expect(screen.getByTestId("install-plugin-git-url")).toBeInTheDocument();
    expect(screen.getByTestId("install-plugin-submit")).toBeInTheDocument();
  });

  // #985 / #902: React Aria omits aria-modal and strips the prop, so the
  // shared stampAriaModal ref is what makes the modality explicit to AT.
  it("stamps aria-modal on the dialog", () => {
    mockInstallActions();
    renderDialog();
    expect(screen.getByRole("dialog")).toHaveAttribute("aria-modal", "true");
  });

  it("validates that the Git URL field is not empty", async () => {
    const user = userEvent.setup();
    const { previewMutate } = mockInstallActions();
    renderDialog();

    await user.click(screen.getByTestId("install-plugin-submit"));
    expect(previewMutate).not.toHaveBeenCalled();
    expect(screen.getByTestId("install-plugin-error")).toHaveTextContent(/enter the git url/i);
  });

  it("switches to the local tab and validates the path field", async () => {
    const user = userEvent.setup();
    const { previewMutate } = mockInstallActions();
    renderDialog();

    await user.click(screen.getByRole("tab", { name: /local directory/i }));
    expect(screen.getByTestId("install-plugin-local-path")).toBeInTheDocument();

    await user.click(screen.getByTestId("install-plugin-submit"));
    expect(previewMutate).not.toHaveBeenCalled();
    expect(screen.getByTestId("install-plugin-error")).toHaveTextContent(
      /enter the absolute path/i,
    );
  });

  it("calls previewInstallPlugin with source=git on submit (IP-TC-007)", async () => {
    const user = userEvent.setup();
    const { previewMutate } = mockInstallActions({
      previewMutate: (body, callbacks) => {
        callbacks.onSuccess?.(makeInstallPreview({ manifest: ECHO }));
      },
    });
    renderDialog();

    await pasteInto(
      user,
      screen.getByTestId("install-plugin-git-url"),
      "https://github.com/example/echo.git",
    );
    await user.click(screen.getByTestId("install-plugin-submit"));

    expect(previewMutate).toHaveBeenCalledWith(
      { source: "git", value: "https://github.com/example/echo.git" },
      expect.any(Object),
    );
    expect(
      await screen.findByRole("heading", { name: /install echo 1\.2\.3/i }),
    ).toBeInTheDocument();
  });

  it("calls previewInstallPlugin with source=local from the local tab (IP-TC-019)", async () => {
    const user = userEvent.setup();
    const { previewMutate } = mockInstallActions({
      previewMutate: (_body, callbacks) => {
        callbacks.onSuccess?.(
          makeInstallPreview({ manifest: ECHO, source: { type: "local", path: "/tmp/my-plugin" } }),
        );
      },
    });
    renderDialog();

    await user.click(screen.getByRole("tab", { name: /local directory/i }));
    await user.type(screen.getByTestId("install-plugin-local-path"), "/tmp/my-plugin");
    await user.click(screen.getByTestId("install-plugin-submit"));

    expect(previewMutate).toHaveBeenCalledWith(
      { source: "local", value: "/tmp/my-plugin" },
      expect.any(Object),
    );
    expect(await screen.findByText("/tmp/my-plugin", { exact: false })).toBeInTheDocument();
  });

  it("renders the server error message verbatim in a red banner (IP-TC-058)", async () => {
    const user = userEvent.setup();
    const apiError = new ApiError(
      "Could not clone repository. git exited with code 128: Repository not found.",
      400,
      "clone-failed",
    );
    mockInstallActions({
      previewMutate: (_body, callbacks) => {
        callbacks.onError?.(apiError);
      },
    });
    renderDialog();

    await pasteInto(
      user,
      screen.getByTestId("install-plugin-git-url"),
      "https://github.com/missing/missing.git",
    );
    await user.click(screen.getByTestId("install-plugin-submit"));

    const banner = await screen.findByTestId("install-plugin-error");
    expect(banner).toHaveAttribute("role", "alert");
    expect(banner).toHaveTextContent(/git exited with code 128/);
    expect(banner).toHaveTextContent(/Repository not found/);
  });

  it("shows the missing-manifest message for the local flow (IP-TC-059)", async () => {
    const user = userEvent.setup();
    const apiError = new ApiError(
      "No roubo-plugin.yaml found in /tmp/empty-dir",
      400,
      "missing-manifest",
    );
    mockInstallActions({
      previewMutate: (_body, callbacks) => {
        callbacks.onError?.(apiError);
      },
    });
    renderDialog();

    await user.click(screen.getByRole("tab", { name: /local directory/i }));
    await user.type(screen.getByTestId("install-plugin-local-path"), "/tmp/empty-dir");
    await user.click(screen.getByTestId("install-plugin-submit"));

    const banner = await screen.findByTestId("install-plugin-error");
    expect(banner).toHaveTextContent(/no roubo-plugin\.yaml found/i);
    expect(banner).toHaveTextContent("/tmp/empty-dir");
  });
});

describe("permissions step", () => {
  function arrangePermissionsStep() {
    const onClose = vi.fn();
    const handles = mockInstallActions({
      previewMutate: (_body, callbacks) => {
        callbacks.onSuccess?.(makeInstallPreview({ manifest: ECHO }));
      },
    });
    renderDialog(onClose);
    return { onClose, ...handles };
  }

  it("lists every declared permission category (IP-TC-007, IP-TC-075 ARIA wiring)", async () => {
    const user = userEvent.setup();
    arrangePermissionsStep();

    await pasteInto(
      user,
      screen.getByTestId("install-plugin-git-url"),
      "https://github.com/example/echo.git",
    );
    await user.click(screen.getByTestId("install-plugin-submit"));

    // Section headings; each is associated with its <section> via aria-labelledby
    // so screen readers announce each category individually (IP-TC-075).
    expect(await screen.findByRole("region", { name: /network hosts/i })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: /credentials/i })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: /filesystem paths/i })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: /child processes/i })).toBeInTheDocument();

    expect(screen.getByText("api.example.com/*")).toBeInTheDocument();
    expect(screen.getByText("token")).toBeInTheDocument();
    expect(screen.getByText("~/.config/echo")).toBeInTheDocument();

    // Source is shown.
    expect(screen.getByText(/git url/i)).toBeInTheDocument();
    expect(screen.getByText("https://github.com/example/echo.git")).toBeInTheDocument();

    // Primary action and cancel are clearly identified by accessible name (IP-TC-075).
    expect(screen.getByRole("button", { name: /install and enable/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^cancel$/i })).toBeInTheDocument();

    // Dialog itself exposes role="dialog" and is named from the Heading (IP-TC-075).
    expect(screen.getByRole("dialog", { name: /install echo/i })).toBeInTheDocument();
  });

  it("HR-TC-022 a confirmed install shows one notice: the server's, and no client success toast", async () => {
    const user = userEvent.setup();
    mockInstallActions({
      previewMutate: (_body, callbacks) => {
        callbacks.onSuccess?.(makeInstallPreview({ manifest: ECHO }));
      },
      confirmMutate: (_token, callbacks) => {
        // The server broadcasts the install's one input-changed notice over the
        // socket before the confirm request resolves.
        publishInputChanged({
          type: "input-changed",
          surface: "plugin",
          outcome: "applied",
          pluginId: "echo",
          summary: "Plugin echo installed.",
        });
        callbacks.onSuccess?.({ plugin: makePluginRecord({ manifest: ECHO }) });
      },
    });
    render(
      <ToastProvider>
        <DialogTrigger isOpen>
          <Button>Install plugin</Button>
          <InstallPluginDialog />
        </DialogTrigger>
        <InputChangeNotices />
      </ToastProvider>,
    );

    await pasteInto(
      user,
      screen.getByTestId("install-plugin-git-url"),
      "https://github.com/example/echo.git",
    );
    await user.click(screen.getByTestId("install-plugin-submit"));
    await user.click(await screen.findByTestId("install-plugin-confirm"));

    await waitFor(() => expect(screen.getByText("Plugin echo installed.")).toBeInTheDocument());
    // `hidden`: the open modal hides the rest of the page from the a11y tree,
    // and both a toast and an input-changed notice are a `status` there.
    const notices = screen.queryAllByRole("status", { hidden: true });
    expect(notices).toHaveLength(1);
    expect(notices[0]).toHaveTextContent("Plugin echo installed.");
    expect(screen.queryByText(/^Installed Echo/)).toBeNull();
  });

  it("calls confirm on Install and enable and closes the dialog (IP-TC-007)", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { confirmMutate } = mockInstallActions({
      previewMutate: (_body, callbacks) => {
        callbacks.onSuccess?.(makeInstallPreview({ manifest: ECHO }));
      },
      confirmMutate: (_token, callbacks) => {
        callbacks.onSuccess?.({ plugin: makePluginRecord({ manifest: ECHO }) });
      },
    });

    render(
      <ToastProvider>
        <DialogTrigger
          isOpen
          onOpenChange={(open) => {
            if (!open) onClose();
          }}
        >
          <Button>Install plugin</Button>
          <InstallPluginDialog />
        </DialogTrigger>
      </ToastProvider>,
    );

    await pasteInto(
      user,
      screen.getByTestId("install-plugin-git-url"),
      "https://github.com/example/echo.git",
    );
    await user.click(screen.getByTestId("install-plugin-submit"));
    await user.click(await screen.findByTestId("install-plugin-confirm"));

    expect(confirmMutate).toHaveBeenCalledWith(
      "11111111-1111-1111-1111-111111111111",
      expect.any(Object),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("Cancel on the permissions screen fires cancelInstallPlugin (no orphan staging)", async () => {
    const user = userEvent.setup();
    const { cancelMutate, onClose } = arrangePermissionsStep();

    await pasteInto(
      user,
      screen.getByTestId("install-plugin-git-url"),
      "https://github.com/example/echo.git",
    );
    await user.click(screen.getByTestId("install-plugin-submit"));
    await user.click(await screen.findByTestId("install-plugin-permissions-cancel"));

    expect(cancelMutate).toHaveBeenCalledWith("11111111-1111-1111-1111-111111111111");
    expect(onClose).toHaveBeenCalled();
  });
});
