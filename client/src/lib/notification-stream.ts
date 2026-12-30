// How long to wait before the stream opens again when the browser gave the
// connection up (readyState CLOSED). A connection that only dropped is reopened by
// the EventSource itself, after the retry delay the server sends.
export const SSE_RECONNECT_MS = 2_000;

/** The name of the lock and of the channel that the windows share. */
const SHARED_NAME = "roubo-notification-stream";

interface StreamHandlers {
  /** The data of one frame. */
  onFrame: (data: string) => void;
  /**
   * The stream is open for the first time. A page reads its data before that, so the frames
   * that the server sent since then are lost.
   */
  onOpen: () => void;
  /** The stream is open again, and the frames that the server sent meanwhile are lost. */
  onResume: () => void;
}

/** What the window that holds the stream sends to the others. */
type SharedMessage = { frame: string } | { opened: true } | { resumed: true };

/**
 * Open the connection to the server, and open it again when it ends. `gap` says that
 * another connection came before this one, so that its first open is a resume.
 */
function connect({ onFrame, onOpen, onResume }: StreamHandlers, gap: boolean): () => void {
  let source: EventSource;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let interrupted = gap;

  const open = () => {
    const next = new EventSource("/api/notifications/stream");
    source = next;
    next.onmessage = (event: MessageEvent<string>) => onFrame(event.data);
    next.onopen = () => {
      // Without an error in between, the browser reports one open.
      if (!interrupted) return onOpen();
      interrupted = false;
      onResume();
    };
    next.onerror = (e) => {
      console.error("[useNotificationStream] SSE error:", e);
      interrupted = true;
      // CLOSED means the browser will not try again on its own.
      if (next.readyState === 2 && reconnectTimer === undefined) {
        next.close();
        reconnectTimer = setTimeout(() => {
          reconnectTimer = undefined;
          open();
        }, SSE_RECONNECT_MS);
      }
    };
  };

  open();

  return () => {
    clearTimeout(reconnectTimer);
    source.close();
  };
}

/**
 * Read the notification stream until the function that it gives is called.
 *
 * All windows of the app read one connection. A browser allows six HTTP/1.1
 * connections to one host, and an event stream holds one for as long as it is open, so
 * with a stream for each window the sixth one leaves none for the requests of the app.
 * The window that has the lock holds the connection and passes each frame on. The
 * browser gives the lock to the next window when that one closes, reloads or crashes.
 *
 * A browser without web locks gets a connection for each window.
 */
export function openNotificationStream(handlers: StreamHandlers): () => void {
  if (!("locks" in navigator)) return connect(handlers, false);

  const { onFrame, onOpen, onResume } = handlers;
  const channel = new BroadcastChannel(SHARED_NAME);
  const send = (message: SharedMessage) => channel.postMessage(message);
  channel.onmessage = ({ data }: MessageEvent<SharedMessage>) => {
    if ("frame" in data) onFrame(data.frame);
    else if ("opened" in data) onOpen();
    else onResume();
  };

  const closed = new AbortController();
  const { signal } = closed;

  /** Hold the connection, and with it the lock, until this window closes the stream. */
  const lead = (gap: boolean) =>
    new Promise<void>((release) => {
      if (signal.aborted) return release();
      const disconnect = connect(
        {
          onFrame: (frame) => {
            send({ frame });
            onFrame(frame);
          },
          onOpen: () => {
            // Another window can have read its data before this open too.
            send({ opened: true });
            onOpen();
          },
          onResume: () => {
            send({ resumed: true });
            onResume();
          },
        },
        gap,
      );
      signal.addEventListener("abort", () => {
        disconnect();
        release();
      });
    });

  const share = async () => {
    const led = await navigator.locks.request(SHARED_NAME, { ifAvailable: true }, async (lock) => {
      if (lock) await lead(false);
      return lock !== null;
    });
    // Another window has the stream. The server can send a frame between the end of
    // that connection and the start of the one here.
    if (!led) await navigator.locks.request(SHARED_NAME, { signal }, () => lead(true));
  };
  share().catch((err: unknown) => {
    if (!signal.aborted) console.error("[useNotificationStream] stream not shared:", err);
  });

  return () => {
    closed.abort();
    channel.close();
  };
}
