import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./plugin-manager.js", () => ({ invoke: vi.fn() }));

import { getPluginSortFields } from "./plugin-sort-fields.js";
import * as pluginManager from "./plugin-manager.js";
import { methodNotFound } from "../../shared/test/plugins.js";
import { expectConsole, unexpectedConsole } from "../../shared/test/console.js";

const PLUGIN_ID = "github-com";

beforeEach(() => {
  vi.mocked(pluginManager.invoke).mockReset();
});

describe("getPluginSortFields", () => {
  it("returns the plugin's sort fields verbatim when getSortFields resolves", async () => {
    const fields = [
      { id: "created", label: "Created", defaultDir: "desc" as const },
      { id: "updated", label: "Updated", defaultDir: "desc" as const },
    ];
    vi.mocked(pluginManager.invoke).mockResolvedValueOnce(fields);

    const result = await getPluginSortFields(PLUGIN_ID);

    expect(result).toEqual(fields);
    expect(pluginManager.invoke).toHaveBeenCalledExactlyOnceWith(
      PLUGIN_ID,
      "getSortFields",
      undefined,
      { timeoutMs: 5_000 },
    );
    // The success path is not a degradation, so it logs nothing.
    expect(unexpectedConsole()).toEqual([]);
  });

  it("returns [] on MethodNotFound so the host renders no picker (CLI-FR-011)", async () => {
    expectConsole("info", "[cut-list-sort] degrade");
    vi.mocked(pluginManager.invoke).mockRejectedValueOnce(methodNotFound("getSortFields"));

    const result = await getPluginSortFields(PLUGIN_ID);

    expect(result).toEqual([]);
  });

  it("logs a structured degradation event on MethodNotFound (CLI-NFR-009)", async () => {
    const logged = expectConsole("info", "[cut-list-sort] degrade");
    vi.mocked(pluginManager.invoke).mockRejectedValueOnce(methodNotFound("getSortFields"));

    await getPluginSortFields(PLUGIN_ID);

    // The whole line, so no secret can be in it.
    expect(logged).toEqual([
      `[cut-list-sort] degrade getSortFields-unsupported plugin=${PLUGIN_ID}`,
    ]);
  });

  it("re-throws non-MethodNotFound errors without logging a degradation event", async () => {
    const transportErr = new Error("connection reset") as Error & { code: string };
    transportErr.code = "rpc-error";
    vi.mocked(pluginManager.invoke).mockRejectedValueOnce(transportErr);

    await expect(getPluginSortFields(PLUGIN_ID)).rejects.toThrow("connection reset");
    // A transport/plugin error is re-thrown, not a degrade-to-default, so no log.
    expect(unexpectedConsole()).toEqual([]);
  });
});
