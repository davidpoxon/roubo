import http from "node:http";
import type { AddressInfo } from "node:net";

const DEFAULT_ROUBO_PORT = "3335";

// How many free ports a start with port 0 tries before it gives up.
const MAX_PORT_TRIES = 10;

/**
 * The address of the Roubo server for a program on this machine. It names `127.0.0.1` and
 * not `localhost`: that name can give `::1` first, where a client whose source port is the
 * port of Roubo connects to itself when nothing listens (#2337).
 */
export function serverOrigin(port: string = process.env.ROUBO_PORT || DEFAULT_ROUBO_PORT): string {
  return `http://127.0.0.1:${port}`;
}

export interface LoopbackListeners {
  port: number;
  /** Stop each listener, and end its open connections. */
  close: () => Promise<void>;
}

function listen(server: http.Server, host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host, port, ipv6Only: host === "::1" }, resolve);
  });
}

async function closeAll(servers: http.Server[]): Promise<void> {
  await Promise.all(
    servers.map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
          server.closeAllConnections();
        }),
    ),
  );
}

/**
 * Listen on `127.0.0.1` and on `::1` with the same port, so that a caller that has
 * `localhost` reaches Roubo and no other program. Port 0 takes a port that is free on both.
 * A machine with no IPv6 loopback address gets the listener on `127.0.0.1` alone.
 */
export async function listenOnLoopback(
  port: number,
  onRequest: http.RequestListener,
  onUpgrade: (...args: http.ServerEventMap["upgrade"]) => void,
): Promise<LoopbackListeners> {
  const makeServer = () => http.createServer(onRequest).on("upgrade", onUpgrade);
  for (let tries = 1; ; tries++) {
    const ipv4 = makeServer();
    await listen(ipv4, "127.0.0.1", port);
    const boundPort = (ipv4.address() as AddressInfo).port;
    const ipv6 = makeServer();
    try {
      await listen(ipv6, "::1", boundPort);
      return { port: boundPort, close: () => closeAll([ipv4, ipv6]) };
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      if (code === "EADDRNOTAVAIL" || code === "EAFNOSUPPORT") {
        console.log("No IPv6 loopback address on this machine: Roubo listens on 127.0.0.1 only");
        return { port: boundPort, close: () => closeAll([ipv4]) };
      }
      await closeAll([ipv4]);
      if (port !== 0 || code !== "EADDRINUSE" || tries === MAX_PORT_TRIES) throw err;
    }
  }
}
