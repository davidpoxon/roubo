// The Vite config of the client for E2E_RUN_MODE=dev (hardening-run-mode.ts): the
// one of `npm run dev`, which also passes the routes of the test harness on to the
// server. A test has one address, and in this mode it is the one of the client.
import os from "node:os";
import path from "node:path";
import { mergeConfig } from "vite";
import client from "../../client/vite.config.js";

export default mergeConfig(client, {
  // Each worker has a temp directory of its own, so two clients share no cache.
  cacheDir: path.join(os.tmpdir(), "roubo-e2e-vite"),
  server: {
    strictPort: true,
    proxy: {
      "/test/__": { target: `http://127.0.0.1:${process.env.DEV_API_PORT}` },
    },
  },
});
