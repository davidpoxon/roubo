import { describe, it, expect, vi } from "vitest";
import { loadStateRunner, resolveBootstrap } from "./bootstrap.js";

const makeImportServer = (port: number) =>
  vi.fn().mockResolvedValue({
    startServer: vi
      .fn()
      .mockResolvedValue({ port, shutdown: vi.fn().mockResolvedValue(undefined) }),
    installAppLogging: vi.fn(),
  });

describe("loadStateRunner", () => {
  it("loads the runner, but not in a development run, whose server opens its own state", async () => {
    const runner = { openState: vi.fn(), markGoodStart: vi.fn() };
    const importRunner = vi.fn().mockResolvedValue(runner);
    expect(await loadStateRunner({ env: { ROUBO_DEV: "1" }, importRunner })).toBeNull();
    expect(importRunner).not.toHaveBeenCalled();
    expect(await loadStateRunner({ env: {}, importRunner })).toBe(runner);
  });
});

describe("resolveBootstrap", () => {
  it("dev mode: returns Vite URL and null handle without importing server", async () => {
    const importServer = makeImportServer(0);
    const result = await resolveBootstrap({ env: { ROUBO_DEV: "1" }, importServer });
    expect(result.url).toBe("http://localhost:3334");
    expect(result.serverHandle).toBeNull();
    expect(importServer).not.toHaveBeenCalled();
  });

  it("production mode: starts server with port 0 and returns its URL", async () => {
    const importServer = makeImportServer(54321);
    const result = await resolveBootstrap({ env: {}, importServer });
    expect(result.url).toBe("http://127.0.0.1:54321");
    expect(result.serverHandle).not.toBeNull();
    expect(result.serverHandle?.port).toBe(54321);
    const { startServer } = await importServer.mock.results[0].value;
    expect(startServer).toHaveBeenCalledWith({ port: 0 });
  });

  it("production mode: sets ROUBO_PRODUCTION=1 on env before calling importServer", async () => {
    const env: Record<string, string> = {};
    let rouboProductionAtCallTime: string | undefined;
    const importServer = vi.fn().mockImplementation(() => {
      rouboProductionAtCallTime = env.ROUBO_PRODUCTION;
      return Promise.resolve({
        startServer: vi
          .fn()
          .mockResolvedValue({ port: 9999, shutdown: vi.fn().mockResolvedValue(undefined) }),
        installAppLogging: vi.fn(),
      });
    });
    await resolveBootstrap({ env, importServer });
    expect(rouboProductionAtCallTime).toBe("1");
    expect(env.ROUBO_PRODUCTION).toBe("1");
  });

  it("dev mode: does not set ROUBO_PRODUCTION", async () => {
    const env: Record<string, string> = { ROUBO_DEV: "1" };
    const importServer = makeImportServer(0);
    await resolveBootstrap({ env, importServer });
    expect(env.ROUBO_PRODUCTION).toBeUndefined();
  });

  it.each(["true", "0", ""])('ROUBO_DEV="%s" is treated as production', async (value) => {
    const importServer = makeImportServer(11111);
    const result = await resolveBootstrap({ env: { ROUBO_DEV: value }, importServer });
    expect(result.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(importServer).toHaveBeenCalled();
  });

  it("propagates startServer rejection", async () => {
    const importServer = vi.fn().mockResolvedValue({
      startServer: vi.fn().mockRejectedValue(new Error("port in use")),
      installAppLogging: vi.fn(),
    });
    await expect(resolveBootstrap({ env: {}, importServer })).rejects.toThrow("port in use");
  });

  it("propagates importServer rejection", async () => {
    const importServer = vi.fn().mockRejectedValue(new Error("module not found"));
    await expect(resolveBootstrap({ env: {}, importServer })).rejects.toThrow("module not found");
  });

  it("installs app logging after the server module is imported and before startServer is called", async () => {
    const calls: string[] = [];
    const importServer = vi.fn().mockImplementation(() => {
      calls.push("imported");
      return Promise.resolve({
        startServer: vi.fn().mockImplementation(() => {
          calls.push("startServer");
          return Promise.resolve({ port: 1, shutdown: vi.fn().mockResolvedValue(undefined) });
        }),
        installAppLogging: vi.fn().mockImplementation(() => {
          calls.push("installAppLogging");
        }),
      });
    });
    await resolveBootstrap({ env: {}, importServer });
    expect(calls).toEqual(["imported", "installAppLogging", "startServer"]);
  });

  it("installs app logging even when startServer goes on to reject", async () => {
    const installAppLogging = vi.fn();
    const importServer = vi.fn().mockResolvedValue({
      startServer: vi.fn().mockRejectedValue(new Error("port in use")),
      installAppLogging,
    });
    await expect(resolveBootstrap({ env: {}, importServer })).rejects.toThrow("port in use");
    expect(installAppLogging).toHaveBeenCalledTimes(1);
  });
});
