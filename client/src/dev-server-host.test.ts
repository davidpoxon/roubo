// @vitest-environment node
import { connect } from "node:net";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createServer, type ViteDevServer } from "vite";

// The visual check of each prototype screen (DCB-TC-137 to DCB-TC-164) starts
// the dev client with `DEV_PORT={port} ROUBO_E2E=1 npm run dev` and waits
// until 127.0.0.1:<port> answers. With no host, Vite bound `localhost`, which
// is ::1 on macOS, so the render never reached the app (DCB-TC-147).

const configFile = fileURLToPath(new URL("../vite.config.ts", import.meta.url));

function canConnect(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

describe("the dev client server", () => {
  let server: ViteDevServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it("DCB-TC-147: listens on 127.0.0.1, where the render of the visual check dials it", async () => {
    server = await createServer({
      configFile,
      logLevel: "silent",
      server: { port: 0, hmr: false, watch: null },
    });
    await server.listen();

    // Where `localhost` resolves to 127.0.0.1 first, the bound address alone
    // would not show that the host setting went away.
    expect(server.config.server.host).toBe("127.0.0.1");
    const address = server.httpServer?.address() as AddressInfo;
    expect(address.address).toBe("127.0.0.1");
    expect(await canConnect("127.0.0.1", address.port)).toBe(true);
  });
});
