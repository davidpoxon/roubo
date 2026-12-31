import type { NotesFile } from "@roubo/shared/update-contracts";
import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";

// The screen `release-many-notes`: 29 releases, and the notes of the oldest one, 0.5.0. One
// of its notes has 157 characters, to show what a band does with a long note.

type Notes = Record<string, [text: string, ...pulls: number[]][]>;

/** The notes of a release, as the Markdown text that the updater gives. */
export function notesFile(version: string, notes: Notes): NotesFile {
  const link = (pull: number) => `[#${pull}](https://github.com/davidpoxon/roubo/pull/${pull})`;
  const bands = Object.entries(notes).map(([kind, items]) =>
    [
      `## ${kind}`,
      ...items.map(([text, ...pulls]) => `- ${[text, ...pulls.map(link)].join(" ")}`),
    ].join("\n"),
  );
  return { version, reviewed: true, body: bands.join("\n\n") };
}

const DAY_MS = 24 * 60 * 60_000;

/** 0.5.26 of 3 December 2026 down to 0.5.0, three days apart. */
const earlier = Array.from({ length: 27 }, (_, index) => ({
  version: `0.5.${26 - index}`,
  buildDate: new Date(Date.UTC(2026, 11, 3, 9) - index * 3 * DAY_MS).toISOString(),
}));

export default {
  selected: "0.5.0",
  state: {
    support: "full",
    running: { version: "0.6.1", kind: "stable", buildDate: "2026-12-21T09:00:00Z" },
    channel: "stable",
    phase: "current",
    // 14:02 of today, on the clock of the user.
    checkedAt: new Date(new Date().setHours(14, 2, 0, 0)).toISOString(),
    targets: [{ version: "0.6.0", buildDate: "2026-12-07T09:00:00Z" }, ...earlier].map((build) => ({
      ...build,
      kind: "stable",
      size: 142_000_000,
      drops: [],
      held: false,
      blocked: build.version === "0.5.0",
    })),
  },
  notes: {
    "0.5.0": notesFile("0.5.0", {
      "Needs action": [
        ["A project that sets ports.start in roubo.yaml must rename that key to ports.base.", 1946],
      ],
      New: [
        ["A jig can start a bench with a fixed set of components.", 1931, 1934, 1940],
        ["The bench header has a jig picker.", 1952],
        ["A project can pin the tools that each bench opens.", 1961, 1963],
        ["A project can name a tool that each new bench opens.", 2400],
        ["The bench header shows the issue that the bench works on.", 2401],
        ["A component can wait for another component before it starts.", 2402],
      ],
      Changed: [
        [
          "Roubo keeps its state under one folder for each install.",
          1925,
          1927,
          1929,
          1933,
          1936,
          1944,
        ],
        ["The settings of a workspace move to the project folder.", 1948],
        ["The bench card shows the component that started last.", 2410],
        ["The settings page groups its entries by project.", 2411],
        ["A tool opens in the workspace folder, not in the project folder.", 2412],
      ],
      Fixed: [
        ["A cleared bench frees its ports before the next bench starts.", 1917],
        ["The terminal of a bench keeps its size after the window changes.", 1919, 1922],
        [
          "A database component that fails its health check shows the reason on the bench card.",
          1924,
        ],
        ["The log of a component no longer loses lines during a fast start.", 1938],
        ["A project with no roubo.yaml shows a clear message, not an empty page.", 1942],
        ["Roubo no longer opens two windows when you start it two times in a row.", 1955],
        [
          "A bench whose database component stops while an agent session writes to it no longer stays in preparing, and the bench card names the component that stopped.",
          2420,
          2421,
          2422,
        ],
        ["A bench card shows the right branch after a rebase.", 2430],
        ["The terminal keeps its scrollback when you change the theme.", 2431],
        ["A component that stops by itself shows its exit code on the bench card.", 2432],
        ["The port of a stopped component is free again at once.", 2433],
        ["A jig with a long name no longer pushes the bench header out of the window.", 2434],
        ["Roubo reads a roubo.yaml with Windows line ends.", 2435],
        ["The log view keeps its place when new lines arrive.", 2436],
        ["A workspace on a branch with a slash in its name opens in each tool.", 2437],
      ],
    }),
  },
} satisfies UpdateScreenFixture;
