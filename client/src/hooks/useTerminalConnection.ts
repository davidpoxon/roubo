import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentLaunchFailure, SessionUnexpectedExit } from "@roubo/shared";

export type ConnectionState = "connecting" | "connected" | "reconnecting" | "ended";

const MAX_AUTO_ATTEMPTS = 5;
const BASE_DELAY_MS = 1000;
const MAX_DELAY_MS = 30_000;
const JITTER_FACTOR = 0.2;
const GHOST_CLOSE_CODE = 4410;

/**
 * A frame that may carry a structured agent launch failure, or the record of an
 * agent that died unexpectedly after launch. Both the replay and the live exit
 * frame carry them, so a tab attached after the process died still receives the
 * error rather than a bare exit code (AP-FR-015).
 */
export interface TerminalSocketMessage {
  type: string;
  data?: string;
  code?: number;
  /**
   * The PTY's size, on a `resize-applied` frame. The server sends one when
   * another viewer resizes the PTY, a moment after the viewer that the PTY had
   * its size from left or was hidden, and when a resize of this viewer crossed such a frame.
   */
  cols?: number;
  rows?: number;
  /**
   * True on a `resize-applied` frame that the server sends because the viewer that the
   * PTY had its size from left or is hidden, absent when a viewer resized the PTY.
   */
  restored?: boolean;
  /**
   * True on an `output` frame that does not end the wait of the session, because
   * it comes within a second of a new size, of a look at a terminal or of text that
   * the server wrote without submitting it. Absent when the wait was over already, and
   * when only this viewer sent the size or the look, which it knows itself.
   */
  redraw?: boolean;
  launchFailure?: AgentLaunchFailure;
  unexpectedExit?: SessionUnexpectedExit;
}

/** The size a PTY reported, in character cells. */
export interface PtySize {
  cols: number;
  rows: number;
}

/** The size of the PTY on a replay frame. */
export interface ReplaySize extends PtySize {
  /** True when an attached viewer has given a size, absent when none has. */
  sizedByView?: boolean;
}

interface UseTerminalConnectionOptions {
  sessionId: string;
  /** Called for each new connection, before any frame of it is sent or received. */
  onOpen?: () => void;
  onReplay: (
    lines: string[],
    exitCode?: number,
    launchFailure?: AgentLaunchFailure,
    unexpectedExit?: SessionUnexpectedExit,
    size?: ReplaySize,
  ) => void;
  onMessage: (msg: TerminalSocketMessage) => void;
}

function backoffDelay(attempt: number): number {
  const base = Math.min(BASE_DELAY_MS * Math.pow(2, attempt - 1), MAX_DELAY_MS);
  const jitter = base * JITTER_FACTOR * (2 * Math.random() - 1);
  return Math.round(base + jitter);
}

export function useTerminalConnection({
  sessionId,
  onOpen,
  onReplay,
  onMessage,
}: UseTerminalConnectionOptions) {
  const [state, setState] = useState<ConnectionState>("connecting");
  const [attempt, setAttempt] = useState(0);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onOpenRef = useRef(onOpen);
  const onReplayRef = useRef(onReplay);
  const onMessageRef = useRef(onMessage);
  const cleanedUpRef = useRef(false);

  useEffect(() => {
    onOpenRef.current = onOpen;
    onReplayRef.current = onReplay;
    onMessageRef.current = onMessage;
  });

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const connect = useCallback(() => {
    if (cleanedUpRef.current) return;

    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws/terminal/${sessionId}`);
    wsRef.current = ws;

    ws.onopen = () => {
      if (cleanedUpRef.current) return;
      onOpenRef.current?.();
      setState("connected");
      setAttempt(0);
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === "replay") {
          // A replay carries the PTY's size, unless the session was restored
          // from disk without a live PTY.
          const size =
            typeof msg.cols === "number" && typeof msg.rows === "number"
              ? { cols: msg.cols, rows: msg.rows, sizedByView: msg.sizedByView }
              : undefined;
          onReplayRef.current(msg.lines, msg.exitCode, msg.launchFailure, msg.unexpectedExit, size);
        } else if (msg.type === "ping") {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "pong" }));
          }
        } else {
          onMessageRef.current(msg);
        }
      } catch {
        // Ignore malformed messages
      }
    };

    ws.onclose = (event) => {
      if (cleanedUpRef.current) return;

      wsRef.current = null;

      if (event.code === GHOST_CLOSE_CODE) {
        setState("ended");
        return;
      }

      setState((prev) => {
        if (prev === "ended") return "ended";
        return "reconnecting";
      });
    };

    ws.onerror = () => {
      console.warn("[ws] WebSocket error for session", sessionId);
    };
  }, [sessionId]);

  // Schedule reconnection
  useEffect(() => {
    if (state !== "reconnecting") return;
    if (cleanedUpRef.current) return;

    setAttempt((prev) => {
      const next = prev + 1;
      if (next > MAX_AUTO_ATTEMPTS) return next;

      const delay = backoffDelay(next);
      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null;
        setState("connecting");
        connect();
      }, delay);

      return next;
    });

    return () => clearReconnectTimer();
  }, [state, connect, clearReconnectTimer]);

  // Initial connection
  useEffect(() => {
    cleanedUpRef.current = false;
    connect();

    return () => {
      cleanedUpRef.current = true;
      clearReconnectTimer();
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [sessionId, connect, clearReconnectTimer]);

  const retry = useCallback(() => {
    if (state === "ended") return;
    clearReconnectTimer();
    setAttempt(0);
    setState("connecting");
    if (wsRef.current) {
      wsRef.current.onclose = null;
      wsRef.current.close();
      wsRef.current = null;
    }
    connect();
  }, [state, connect, clearReconnectTimer]);

  return {
    wsRef,
    state,
    attempt,
    retry,
  };
}
