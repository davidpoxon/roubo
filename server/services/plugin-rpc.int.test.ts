import { assert, describe, it, expect, afterEach, beforeEach } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ErrorCodes, ResponseError } from "vscode-jsonrpc/node";
import { thrownBy } from "../test/thrown.js";
import { oneTurn, waitFor } from "../test/waits.js";
import { createConnection, CancellationTokenSource } from "./plugin-rpc.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ECHO_ENTRY = path.join(here, "__fixtures__", "plugins", "echo", "index.cjs");
const CALLER_ENTRY = path.join(here, "__fixtures__", "plugins", "caller", "index.cjs");

const spawnedProcs: ChildProcess[] = [];

afterEach(async () => {
  for (const proc of spawnedProcs) {
    if (!proc.killed && proc.pid !== undefined) {
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
  }
  spawnedProcs.length = 0;
});

function spawnEcho(): ChildProcess {
  const proc = spawn(process.execPath, [ECHO_ENTRY], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  spawnedProcs.push(proc);
  return proc;
}

function spawnCaller(): ChildProcess {
  const proc = spawn(process.execPath, [CALLER_ENTRY], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  spawnedProcs.push(proc);
  return proc;
}

describe("plugin-rpc", () => {
  it("round-trips a request to a child process", async () => {
    const proc = spawnEcho();
    const conn = createConnection(proc);
    const tokenSource = new CancellationTokenSource();
    const result = await conn.sendRequest<{ hello: string }>(
      "echo",
      { hello: "world" },
      tokenSource.token,
    );
    expect(result).toEqual({ hello: "world" });
    conn.dispose();
    tokenSource.dispose();
  });

  it("fires onClose when the child exits", async () => {
    const proc = spawnEcho();
    const conn = createConnection(proc);
    const closed = new Promise<void>((resolve) => conn.onClose(resolve));
    proc.kill("SIGTERM");
    await expect(closed).resolves.toBeUndefined();
    conn.dispose();
  });

  it("throws when the child has no piped stdio", () => {
    const fakeProc = {} as ChildProcess;
    expect(() => createConnection(fakeProc)).toThrow();
  });

  it("dispatches incoming requests from the child to onRequest handlers", async () => {
    const proc = spawnCaller();
    const conn = createConnection(proc);
    conn.onRequest<{ slot: string }, { value: string }>("host.example", (params) => ({
      value: `got:${params.slot}`,
    }));

    const tokenSource = new CancellationTokenSource();
    const response = await conn.sendRequest<{ ok: boolean; result: { value: string } }>(
      "invokeHost",
      { method: "host.example", payload: { slot: "abc" } },
      tokenSource.token,
    );

    expect(response).toEqual({ ok: true, result: { value: "got:abc" } });
    conn.dispose();
    tokenSource.dispose();
  });

  it("routes an unregistered method to the star fallback handler end-to-end (#893)", async () => {
    const proc = spawnCaller();
    const conn = createConnection(proc);
    // A single-function registration installs the star/fallback handler that
    // vscode-jsonrpc invokes for any method without a specific handler. This is
    // the production path the broker relies on to reply its own descriptive
    // -32601 instead of the transport's bare one, so exercise the routing
    // through a real connection (the broker's message content is covered
    // separately in component-broker.test.ts).
    conn.onRequest((method) => {
      throw new ResponseError(-32601, `Method not found: "${method}"`, {
        code: "method-not-found",
        method,
      });
    });

    const tokenSource = new CancellationTokenSource();
    const response = await conn.sendRequest<{
      ok: boolean;
      error: { code: number; message: string; data: { code: string; method: string } };
    }>("invokeHost", { method: "host.nope.unregistered", payload: {} }, tokenSource.token);

    expect(response.ok).toBe(false);
    expect(response.error.code).toBe(-32601);
    expect(response.error.message).toContain("host.nope.unregistered");
    expect(response.error.data).toMatchObject({
      code: "method-not-found",
      method: "host.nope.unregistered",
    });
    conn.dispose();
    tokenSource.dispose();
  });
});

// Node turns a rejection that nothing handles into an uncaught exception, which
// ends the host with every project and bench in it (#927).
describe("a plugin that dies while the host writes to it", () => {
  let unhandled: unknown[];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  beforeEach(() => {
    unhandled = [];
    process.on("unhandledRejection", onUnhandled);
  });
  afterEach(() => {
    process.off("unhandledRejection", onUnhandled);
  });

  it("fails a request at once, and the host survives", async () => {
    const proc = spawnEcho();
    const conn = createConnection(proc);
    const rpcErrors: Error[] = [];
    conn.onError((error) => rpcErrors.push(error));
    const tokenSource = new CancellationTokenSource();

    // The request goes out before the connection sees the `close` event of stdin.
    assert(proc.stdin);
    proc.stdin.destroy();
    const error = await thrownBy(() =>
      conn.sendRequest("echo", { hello: "world" }, tokenSource.token),
    );

    expect(error).toMatchObject({ code: ErrorCodes.MessageWriteError });
    expect(rpcErrors).toHaveLength(1);
    // Node reports the rejection in the same turn of the event loop.
    await oneTurn();
    expect(unhandled).toEqual([]);
    conn.dispose();
    tokenSource.dispose();
  });

  it("cannot get a reply, and the host survives", async () => {
    const proc = spawnCaller();
    const conn = createConnection(proc);
    const rpcErrors: Error[] = [];
    conn.onError((error) => rpcErrors.push(error));
    conn.onRequest("host.example", () => {
      proc.stdin?.destroy();
      return { value: "never sent" };
    });
    const tokenSource = new CancellationTokenSource();
    const request = thrownBy(() =>
      conn.sendRequest(
        "invokeHost",
        { method: "host.example", payload: { slot: "abc" } },
        tokenSource.token,
      ),
    );

    // The library writes the reply, and when that fails an error reply. Only the
    // rejection of the second write can be left with nothing to handle it.
    await waitFor(() => rpcErrors.length >= 2);
    expect(rpcErrors).toHaveLength(2);
    await oneTurn();
    expect(unhandled).toEqual([]);
    conn.dispose();
    await request;
    tokenSource.dispose();
  });
});
