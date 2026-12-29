/** Names one window of the desktop app, and what it shows. */
type RouboWindowKey = "main" | `bench:${string}:${number}` | `facet:${string}:${number}:${string}`;

/** The answer to a call that opens a window. */
interface RouboWindowOpened {
  /**
   * `focused`: the window was open already. `warned`: it opened, and is the
   * fourth one. `refused`: it did not open, because `cap` windows are open.
   */
  status: "opened" | "focused" | "warned" | "refused";
  /** How many windows are open after the call, without the main window. */
  open: number;
  cap: number;
}

interface RouboSessionRef {
  projectId: string;
  benchId: number;
  sessionId: string;
}

interface Window {
  roubo?: {
    onDeepLink: (callback: (url: string) => void) => () => void;
    onNavigate: (callback: (path: string) => void) => () => void;
    getAppVersion: () => Promise<string>;
    platform: string;
    setTitleBarOverlayTheme: (theme: "light" | "dark") => void;
    setBadgeCount: (count: number) => void;
    writeClipboard: (text: string) => Promise<boolean>;
    /** With an id, the desktop app shows the notification one time for all windows. */
    showNotification: (req: { id?: string; title: string; body: string; routeTo?: string }) => void;
    /** The key of the window that shows this page. */
    windowKey: RouboWindowKey;
    /**
     * `route` is the page of this bench, with a query or a hash, and is that page when it
     * is left out. A window that is open already keeps its page, whatever the route. The
     * promise rejects for an id or a route that is not allowed, and while Roubo quits.
     */
    openBenchWindow: (
      projectId: string,
      benchId: number,
      route?: string,
    ) => Promise<RouboWindowOpened>;
    tearOffTerminal: (
      projectId: string,
      benchId: number,
      sessionId: string,
    ) => Promise<RouboWindowOpened>;
    /**
     * Close the window of `key`, or the window of this page. The last window stays open,
     * because Roubo quits without one.
     */
    closeWindow: (key?: RouboWindowKey) => Promise<void>;
    /** Bring the window that has the session to the front, and tell its page. */
    focusSession: (projectId: string, benchId: number, sessionId: string) => Promise<void>;
    onFocusSession: (callback: (session: RouboSessionRef) => void) => () => void;
    listWindows: () => Promise<{ keys: RouboWindowKey[] }>;
    onWindowsChanged: (callback: (windows: { keys: RouboWindowKey[] }) => void) => () => void;
    layout: {
      /** The split tree of each bench, by `<projectId>:<benchId>`. */
      get: () => Promise<Record<string, unknown>>;
      /** Keep the split tree of a bench. `null` removes it. */
      setSplit: (benchKey: string, tree: unknown) => Promise<void>;
    };
    /** Another window changed the split tree of a bench. */
    onLayoutChanged: (callback: (change: { benchKey: string }) => void) => () => void;
  };
}
