// The install of a plugin from a git address or a folder, for a test that
// replaces the module `hooks/usePlugins` with a mock.
import { vi } from "vitest";
import type { InstallPreview, PluginRecord } from "@roubo/shared";
import {
  useInstallPluginCancel,
  useInstallPluginConfirm,
  useInstallPluginPreview,
} from "../hooks/usePlugins";
import { idleMutation } from "./mutations";

/** What an action does with the callbacks of its caller. */
export type Action<Vars, Data> = (
  vars: Vars,
  callbacks: { onSuccess?: (data: Data) => void; onError?: (err: unknown) => void },
) => void;

export interface InstallActions {
  previewMutate?: Action<{ source: "git" | "local"; value: string }, InstallPreview>;
  confirmMutate?: Action<string, { plugin: PluginRecord }>;
  cancelMutate?: (token: string) => void;
}

/** The three install actions do what `actions` says, and nothing by default. */
export function mockInstallActions(actions: InstallActions = {}) {
  const previewMutate = vi.fn(actions.previewMutate);
  const confirmMutate = vi.fn(actions.confirmMutate);
  const cancelMutate = vi.fn(actions.cancelMutate);
  vi.mocked(useInstallPluginPreview).mockReturnValue(idleMutation({ mutate: previewMutate }));
  vi.mocked(useInstallPluginConfirm).mockReturnValue(idleMutation({ mutate: confirmMutate }));
  vi.mocked(useInstallPluginCancel).mockReturnValue(idleMutation({ mutate: cancelMutate }));
  return { previewMutate, confirmMutate, cancelMutate };
}
