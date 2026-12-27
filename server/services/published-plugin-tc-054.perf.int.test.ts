/**
 * HR-TC-054 (HR-NFR-005): the published `github-com` plugin, built against the
 * SDK of its release, loads in this server with no change, and the major version
 * of the SDK is the one before hot reload.
 *
 * The test reads the signed catalog of Roubo and downloads the release that it
 * names, so it needs the network. The run of the performance harnesses is the one
 * that no pull request waits for, so RUN_PERF_HARNESS=1 gates it. The keychain is
 * the stand-in and holds no token, so the plugin answers that it has none. No test
 * here signs in to GitHub.
 */
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import type { ConnectionStatus, InstallPreview, PluginRecord } from "@roubo/shared";
import semver from "semver";
import { allowConsole } from "../../shared/test/console.js";
import { useLiveServer } from "../test/live-server.js";

const RUN = process.env.RUN_PERF_HARNESS === "1";
/** Version 0.8.0 of the SDK was released before the first change of hot reload. */
const SDK_MAJOR_BEFORE_HOT_RELOAD = 0;
const sdk = JSON.parse(
  fs.readFileSync(new URL("../../plugin-sdk/package.json", import.meta.url), "utf-8"),
) as { version: string };

describe.runIf(RUN)("HR-TC-054: the published github-com plugin", () => {
  const server = useLiveServer();

  async function request<T>(method: "GET" | "POST", route: string): Promise<T> {
    const response = await fetch(`${server.origin}/api${route}`, { method });
    const body = (await response.json()) as T;
    expect(response.ok, `${method} ${route}: ${JSON.stringify(body)}`).toBe(true);
    return body;
  }

  it("installs from the live catalog, holds its consent, and answers for its connection", async () => {
    allowConsole("info", /./);
    const preview = await request<InstallPreview>(
      "POST",
      "/marketplace/plugins/github-com/install",
    );
    await request("POST", `/plugins/install/${preview.stagingToken}/confirm`);

    const { plugins } = await request<{ plugins: PluginRecord[] }>("GET", "/plugins");
    const plugin = plugins.find(({ id }) => id === "github-com");
    expect(plugin).toMatchObject({ status: "enabled", lastError: null });
    expect(plugin?.manifest?.version).toBe(preview.manifest.version);
    const consent = await request<{ consentedAt?: string }>("GET", "/plugins/github-com/consent");
    const connection = await request<ConnectionStatus>(
      "GET",
      "/plugins/github-com/connection-status",
    );
    process.stdout.write(
      `${JSON.stringify({ kind: "perf-evidence", tc: "HR-TC-054", version: preview.manifest.version, sdk: sdk.version, connection })}\n`,
    );
    expect(consent.consentedAt).toEqual(expect.any(String));
    // Only the plugin itself can say this: the server asks it over their link.
    expect(connection).toMatchObject({
      state: "auth-problem",
      detail: expect.stringContaining("GitHub token not set"),
    });
    expect(semver.major(sdk.version)).toBe(SDK_MAJOR_BEFORE_HOT_RELOAD);
  }, 120_000);
});
