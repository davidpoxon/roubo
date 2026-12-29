import type { Page, WebSocketRoute } from "@playwright/test";

/**
 * The sockets of the terminals of a page that gave their terminal a frame, so they
 * are open. A terminal drops a key that comes before that, so wait for its socket
 * before you type. Call this before the page opens the terminal.
 */
export async function openTerminalSockets(page: Page): Promise<WebSocketRoute[]> {
  const open: WebSocketRoute[] = [];
  await page.routeWebSocket(/\/ws\/terminal\//, (socket) => {
    socket.connectToServer().onMessage((frame) => {
      socket.send(frame);
      if (!open.includes(socket)) open.push(socket);
    });
  });
  return open;
}
