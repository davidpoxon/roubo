import type { RecoveryState } from "../recovery-window.js";

// The screens of the recovery window with no desktop app behind them, for a developer and for
// a visual check. With ROUBO_E2E=1, the dev server of the client serves the page at
// /recovery.html?state=<screen>, and loads this file before it (client/vite.config.ts). The
// desktop app never loads this file.

const LOG_FILE = "~/.roubo/logs/updates.log";

const NEWER: RecoveryState = {
  running: "0.5.2",
  problem: { kind: "newer", writtenBy: "0.6.1", format: 7 },
  offered: "0.6.1",
  logFile: LOG_FILE,
};

const SERVER: RecoveryState = {
  running: "0.6.1",
  problem: {
    kind: "server",
    message: "Error: listen EADDRINUSE 127.0.0.1:3334",
    isStateChanged: false,
  },
  offered: "0.6.0",
  logFile: LOG_FILE,
};

const SCREENS: Record<string, RecoveryState> = {
  "recovery-newer": NEWER,
  "recovery-downloading": { ...NEWER, update: { phase: "downloading", size: 142_000_000 } },
  "recovery-ready": { ...NEWER, update: { phase: "ready" } },
  "recovery-offline": { ...NEWER, update: { phase: "failed", reason: "unreachable" } },
  "recovery-failed-step": {
    running: "0.6.1",
    problem: {
      kind: "failed-step",
      step: 14,
      title: "layout of the bench windows",
      reason:
        "The file window-layout.json has a value that the step cannot read: benches[2].panes.",
      isPutBack: true,
    },
    offered: "0.6.0",
    logFile: LOG_FILE,
  },
  "recovery-server": SERVER,
  "recovery-losses": {
    ...SERVER,
    losses: ["The saved layout of each bench window.", "The order of the pinned projects."],
  },
  "recovery-return-failed": { ...SERVER, failedReturn: "0.6.0" },
};

const screen = new URLSearchParams(window.location.search).get("state") ?? "";
const nothing = () => Promise.resolve();

window.rouboRecovery = {
  getState: () => Promise.resolve(SCREENS[screen] ?? null),
  chooseTarget: nothing,
  applyNow: nothing,
  tryAgain: nothing,
};
