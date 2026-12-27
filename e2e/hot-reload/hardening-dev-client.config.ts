// The Vite config of the client for E2E_RUN_MODE=dev (hardening-run-mode.ts): the
// one of `npm run dev`, which also passes the routes of the test harness on to the
// server. A test has one address, and in this mode it is the one of the client.
import os from "node:os";
import path from "node:path";
import { mergeConfig } from "vite";
import client from "../../client/vite.config.js";

// The server listens on 127.0.0.1 only. `localhost` can also name ::1, and Node then
// gives the first address 250 ms. When Vite is busy for longer, for example on a slow
// runner, Node can drop a good connection. Then ::1 refuses, and the request gets a
// 502. A single address has no such limit.
const server = `127.0.0.1:${process.env.DEV_API_PORT}`;

export default mergeConfig(client, {
  // Each worker has a temp directory of its own, so two clients share no cache.
  cacheDir: path.join(os.tmpdir(), "roubo-e2e-vite"),
  server: {
    strictPort: true,
    proxy: {
      "/api": { target: `http://${server}` },
      "/ws": { target: `ws://${server}` },
      "/test/__": { target: `http://${server}` },
    },
  },
});
