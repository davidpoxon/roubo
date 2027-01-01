import net from "node:net";
import { describe, it, expect, vi, afterEach } from "vitest";
import { expectConsole } from "../../shared/test/console.js";
import { listenOnLoopback, type LoopbackListeners } from "./loopback.js";

const start = (port: number) =>
  listenOnLoopback(
    port,
    (_req, res) => res.end("roubo"),
    () => {},
  );

const answer = (host: string, port: number) =>
  fetch(`http://${host}:${port}/`).then((res) => res.text());

/** Fail the first listen on `::1` with `code`. Gives the port that each listen on `::1` asked for. */
function failFirstIpv6Listen(code: string): number[] {
  const asked: number[] = [];
  const listen = net.Server.prototype.listen;
  vi.spyOn(net.Server.prototype, "listen").mockImplementation(function (
    this: net.Server,
    ...args: any[]
  ) {
    const { host, port } = args[0] as net.ListenOptions;
    if (host !== "::1") return listen.apply(this, args as any);
    asked.push(port as number);
    if (asked.length > 1) return listen.apply(this, args as any);
    queueMicrotask(() => this.emit("error", Object.assign(new Error(`listen ${code}`), { code })));
    return this;
  });
  return asked;
}

describe("listenOnLoopback (#2337)", () => {
  let listeners: LoopbackListeners | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    await listeners?.close();
    listeners = undefined;
  });

  it("with port 0, takes another port when the first one is not free on ::1", async () => {
    const asked = failFirstIpv6Listen("EADDRINUSE");

    listeners = await start(0);

    expect(asked).toHaveLength(2);
    expect(listeners.port).toBe(asked[1]);
    await expect(answer("127.0.0.1", listeners.port)).resolves.toBe("roubo");
    await expect(answer("[::1]", listeners.port)).resolves.toBe("roubo");
    // The listener of the first try is gone.
    await expect(answer("127.0.0.1", asked[0])).rejects.toThrow();
  });

  it.each(["EADDRNOTAVAIL", "EAFNOSUPPORT"])(
    "listens on 127.0.0.1 alone and logs it one time when ::1 gives %s",
    async (code) => {
      failFirstIpv6Listen(code);
      const lines = expectConsole("log", "No IPv6 loopback address on this machine");

      listeners = await start(0);

      await expect(answer("127.0.0.1", listeners.port)).resolves.toBe("roubo");
      expect(lines).toHaveLength(1);
    },
  );
});
