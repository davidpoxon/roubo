import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const port = parseInt(process.env.DEV_PORT || "3334", 10);
const apiPort = parseInt(process.env.DEV_API_PORT || "3335", 10);

export default defineConfig({
  plugins: [tailwindcss(), react()],
  server: {
    // Listen on the IPv4 loopback, as the API server does. With no host, Vite
    // binds `localhost`, which Node resolves to ::1 first on macOS, so a client
    // that dials 127.0.0.1 (the render of the visual check) never connects.
    // A browser that opens `localhost` still falls back to 127.0.0.1.
    host: "127.0.0.1",
    port,
    proxy: {
      "/api": {
        target: `http://localhost:${apiPort}`,
        configure: (proxy) => {
          setImmediate(() => {
            proxy.removeAllListeners("error");
            proxy.on("error", () => {
              console.warn(
                "[proxy] Server not ready: /api request failed, will retry when server starts",
              );
            });
          });
        },
      },
      "/ws": {
        target: `ws://localhost:${apiPort}`,
        ws: true,
        configure: (proxy) => {
          setImmediate(() => {
            proxy.removeAllListeners("error");
            proxy.removeAllListeners("proxyReqWs");
            proxy.on("error", () => {
              console.warn("[proxy] Server not ready: WebSocket will reconnect automatically");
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
