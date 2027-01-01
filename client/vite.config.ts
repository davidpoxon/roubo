import fs from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { RECOVERY_FONTS, recoveryTokens } from "../electron/src/packaging/copy-resources.js";

const port = parseInt(process.env.DEV_PORT || "3334", 10);
const apiPort = parseInt(process.env.DEV_API_PORT || "3335", 10);

// One address, and not `localhost`: that name can also give ::1, and Node then gives the
// first address 250 ms. When Vite is busy for longer, Node drops a good connection. And on
// a machine with no IPv6 loopback address, the API server listens on 127.0.0.1 alone.
const api = `127.0.0.1:${apiPort}`;

const repoRoot = path.resolve(import.meta.dirname, "..");
const recoverySource = path.join(repoRoot, "electron", "src", "recovery");

/**
 * With ROUBO_E2E=1, serve the page of the recovery window of the desktop app at
 * `/recovery.html?state=<screen>`, with a screen of `recovery-fixtures.ts` in place of the app.
 */
const recoveryPage: Plugin = {
  name: "roubo-recovery-page",
  apply: "serve",
  configureServer(server) {
    if (process.env.ROUBO_E2E !== "1") return;
    const answer = async (
      pathname: string,
    ): Promise<[type: string, body: string | Buffer] | null> => {
      const read = (file: string) => fs.promises.readFile(path.join(recoverySource, file), "utf8");
      if (pathname === "/recovery.html") {
        const page = '<script type="module" src="./recovery-page.js"></script>';
        const fixtures = page.replace("recovery-page", "recovery-fixtures");
        return [
          "text/html",
          (await read("recovery.html")).replace(page, `${fixtures}\n    ${page}`),
        ];
      }
      if (pathname === "/recovery.css") return ["text/css", await read("recovery.css")];
      if (pathname === "/recovery-tokens.css") return ["text/css", await recoveryTokens(repoRoot)];
      const font = /^\/fonts\/([a-z0-9-]+\.woff2)$/.exec(pathname)?.[1];
      if (font === undefined) return null;
      return ["font/woff2", await fs.promises.readFile(path.join(repoRoot, RECOVERY_FONTS, font))];
    };
    server.middlewares.use((req, res, next) => {
      const { pathname } = new URL(req.url ?? "/", "http://127.0.0.1");
      // Vite compiles the scripts of the page.
      const script = /^\/(recovery-(?:page|fixtures))\.js$/.exec(pathname)?.[1];
      if (script !== undefined) req.url = `/@fs${path.join(recoverySource, `${script}.ts`)}`;
      answer(pathname).then((found) => {
        if (!found) return next();
        res.setHeader("Content-Type", found[0]);
        res.end(found[1]);
      }, next);
    });
  },
};

export default defineConfig({
  plugins: [tailwindcss(), react(), recoveryPage],
  server: {
    // Listen on the IPv4 loopback, which each machine has. With no host, Vite
    // binds `localhost`, which Node resolves to ::1 first on macOS, so a client
    // that dials 127.0.0.1 never connects.
    // A browser that opens `localhost` still falls back to 127.0.0.1.
    host: "127.0.0.1",
    port,
    proxy: {
      "/api": {
        target: `http://${api}`,
        configure: (proxy) => {
          setImmediate(() => {
            proxy.removeAllListeners("error");
            // A server that ends in the middle of an answer sends no error here. An
            // event stream then stays open, and the browser connects no more.
            proxy.on("proxyRes", (answer, _req, res) => {
              answer.once("close", () => {
                if (!answer.complete) res.destroy();
              });
            });
            proxy.on("error", (_err, _req, res) => {
              console.warn("[proxy] Server not ready: /api request failed");
              if ("writeHead" in res && !res.headersSent) {
                res.writeHead(502, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "The Roubo server did not answer" }));
              } else {
                res.destroy();
              }
            });
          });
        },
      },
      "/ws": {
        target: `ws://${api}`,
        ws: true,
        configure: (proxy) => {
          setImmediate(() => {
            proxy.removeAllListeners("error");
            proxy.removeAllListeners("proxyReqWs");
            proxy.on("error", (_err, _req, socket) => {
              console.warn("[proxy] Server not ready: WebSocket will reconnect automatically");
              // The browser connects again only after the socket has ended.
              socket.end();
            });
            proxy.on("proxyReqWs", (_proxyReq, _req, socket) => {
              socket.on("error", () => {});
            });
          });
        },
      },
    },
  },
});
