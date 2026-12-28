import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const port = parseInt(process.env.DEV_PORT || "3334", 10);
const apiPort = parseInt(process.env.DEV_API_PORT || "3335", 10);

// The API server listens on 127.0.0.1 only. `localhost` can also name ::1, and Node
// then gives the first address 250 ms: when Vite is busy for longer, Node drops the
// good connection and ::1 refuses it. One address has no such limit.
const api = `127.0.0.1:${apiPort}`;

export default defineConfig({
  plugins: [tailwindcss(), react()],
  server: {
    // Listen on the IPv4 loopback, as the API server does. With no host, Vite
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
