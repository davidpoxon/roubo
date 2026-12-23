import type { ITheme } from "@xterm/xterm";

// Every colour is a DESIGN.md terminal role. design-tokens/semantic-dark.css
// switches each variable under `.dark`, but xterm parses its theme colours
// itself and cannot take a `var(...)` string the way CodeMirror can, so the
// roles are resolved to values in components/Terminal.tsx, and resolved again
// when the theme changes.
// The well in TerminalTabs paints the same `terminal-ground`, so the host
// padding shows no rim.
export const TERMINAL_THEME_ROLES = {
  background: "terminal-ground",
  foreground: "terminal-text",
  cursor: "terminal-cursor",
  selectionBackground: "terminal-selection",
  black: "terminal-ansi-black",
  red: "terminal-ansi-red",
  green: "terminal-ansi-green",
  yellow: "terminal-ansi-yellow",
  blue: "terminal-ansi-blue",
  magenta: "terminal-ansi-magenta",
  cyan: "terminal-ansi-cyan",
  white: "terminal-ansi-white",
  brightBlack: "terminal-ansi-bright-black",
  brightRed: "terminal-ansi-bright-red",
  brightGreen: "terminal-ansi-bright-green",
  brightYellow: "terminal-ansi-bright-yellow",
  brightBlue: "terminal-ansi-bright-blue",
  brightMagenta: "terminal-ansi-bright-magenta",
  brightCyan: "terminal-ansi-bright-cyan",
  brightWhite: "terminal-ansi-bright-white",
} as const satisfies Partial<Record<keyof ITheme, string>>;
