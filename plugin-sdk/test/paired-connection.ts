// The two ends of a plugin's connection, in memory.
import { PassThrough } from "node:stream";
import {
  createMessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
  type MessageConnection,
} from "vscode-jsonrpc/node";

export interface PairedConnection {
  /** The streams for the `define*Plugin` call under test. */
  pluginStreams: { input: PassThrough; output: PassThrough };
  /** The end of the host, which listens. */
  hostConnection: MessageConnection;
  dispose: () => void;
}

/** Connect a plugin to a host that the test plays. */
export function pairedConnection(): PairedConnection {
  const hostToPlugin = new PassThrough();
  const pluginToHost = new PassThrough();
  const hostConnection = createMessageConnection(
    new StreamMessageReader(pluginToHost),
    new StreamMessageWriter(hostToPlugin),
  );
  hostConnection.listen();
  return {
    pluginStreams: { input: hostToPlugin, output: pluginToHost },
    hostConnection,
    dispose: () => {
      try {
        hostConnection.dispose();
      } catch {
        // It is already disposed.
      }
    },
  };
}
