import { vi } from "vitest";
import * as activePlugin from "../services/active-plugin.js";
import * as pluginManager from "../services/plugin-manager.js";

/**
 * Make the github.com plugin the active one for the next call. It gives issue 42
 * with `body` and one comment, or fails each call with `fail`. The test file
 * mocks the two services.
 */
export function activateGitHub(opts: { body?: string; fail?: Error } = {}): void {
  vi.mocked(activePlugin.resolveActivePlugin).mockReturnValueOnce({
    pluginId: "github-com",
    integrationId: "github-com",
    pageSize: 50,
  });
  vi.mocked(pluginManager.invoke).mockImplementation(async (_pluginId, method) => {
    if (opts.fail) throw opts.fail;
    if (method === "getComments") {
      return [{ author: { displayName: "octocat" }, body: "formatted" }] as never;
    }
    return {
      title: "Fix the widget",
      body: opts.body ?? null,
      externalUrl: "https://github.com/owner/repo/issues/42",
    } as never;
  });
}
