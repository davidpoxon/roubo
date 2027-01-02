import type { ChildProcess } from "node:child_process";
import {
  CancellationTokenSource,
  createMessageConnection,
  ErrorCodes,
  ResponseError,
  StreamMessageReader,
  StreamMessageWriter,
  type CancellationToken,
  type MessageConnection,
} from "vscode-jsonrpc/node";

export interface JsonRpcConnection {
  /**
   * Send a request to the plugin. It rejects at once when the write fails, for
   * example because the plugin died, so each caller handles a rejection (#927).
   */
  sendRequest<T>(method: string, params: unknown, token: CancellationToken): Promise<T>;
  onRequest<P = unknown, R = unknown>(method: string, handler: (params: P) => R | Promise<R>): void;
  /**
   * Register a fallback (star) handler invoked for any request method that has
   * no specific handler registered. vscode-jsonrpc routes an unregistered method
   * to the star handler (with the method name and params) only when no specific
   * handler matched, instead of auto-replying its bare -32601. This lets a caller
   * emit its own descriptive method-not-found error (#893).
   */
  onRequest(handler: (method: string, params: unknown) => unknown): void;
  onNotification<P = unknown>(method: string, handler: (params: P) => void): void;
  onError(handler: (error: Error) => void): void;
  onClose(handler: () => void): void;
  dispose(): void;
}

export function createConnection(proc: ChildProcess): JsonRpcConnection {
  if (!proc.stdout || !proc.stdin) {
    throw new Error("Child process must have piped stdin and stdout");
  }

  const reader = new StreamMessageReader(proc.stdout);
  const writer = new StreamMessageWriter(proc.stdin);
  const connection: MessageConnection = createMessageConnection(reader, writer);

  let disposed = false;
  connection.listen();

  return {
    sendRequest<T>(method: string, params: unknown, token: CancellationToken) {
      return connection.sendRequest<T>(method, params, token);
    },
    onRequest(
      methodOrHandler: string | ((method: string, params: unknown) => unknown),
      handler?: (params: unknown) => unknown,
    ) {
      // Star form: a single function argument registers a fallback handler that
      // vscode-jsonrpc invokes (with the method name) for any request without a
      // specific handler, so the caller can reply its own descriptive -32601
      // instead of the transport's bare one (#893).
      if (typeof methodOrHandler === "function") {
        const starHandler = methodOrHandler;
        connection.onRequest((method: string, params: unknown) => starHandler(method, params));
        return;
      }
      connection.onRequest(methodOrHandler, (params: unknown) => handler?.(params));
    },
    onNotification<P>(method: string, handler: (params: P) => void) {
      connection.onNotification(method, (params: P) => handler(params));
    },
    onError(handler) {
      // The connection also reports the errors of its reader and its writer, and
      // their close.
      connection.onError(([error]) => handler(error));
    },
    onClose(handler) {
      connection.onClose(handler);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      try {
        connection.dispose();
      } catch {
        // ignore: child may already be gone
      }
    },
  };
}

/** The errors that this side of the connection gives to a request that it cannot finish. */
const OWN_ERRORS: number[] = [
  ErrorCodes.PendingResponseRejected,
  ErrorCodes.MessageWriteError,
  ErrorCodes.ConnectionInactive,
];

/**
 * Resolves when the plugin gives its first answer. No plugin has this method, so the answer is
 * the "method not found" that the connection of each plugin sends by itself. Never resolves for
 * a plugin that goes away first: its exit says so.
 */
export async function isAnswering(connection: JsonRpcConnection): Promise<void> {
  try {
    await connection.sendRequest("$/roubo/started", {}, new CancellationTokenSource().token);
  } catch (error) {
    if (error instanceof ResponseError && !OWN_ERRORS.includes(error.code)) return;
    await new Promise(() => undefined);
  }
}

export { CancellationTokenSource };
export type { CancellationToken };
