import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import { notesFile } from "./release-many-notes";
import updates from "./updates";
import downloading from "./updates-downloading";

// The screen `updates-ready`: the download of 0.6.2 is complete. The list has 30 releases, and
// the version of the oldest one has 157 characters.

const LATER = downloading.state.wanted;

export default {
  state: {
    ...downloading.state,
    phase: "ready",
    ready: LATER,
    targets: [{ ...LATER, drops: [], held: false, blocked: false }, ...updates.state.targets],
  },
  notes: {
    "0.6.2": notesFile("0.6.2", {
      "Needs action": [
        ["A project with a ports.base below 1024 must set a higher value in roubo.yaml.", 2311],
      ],
      New: [
        ["A bench can show two terminals side by side.", 2301, 2304],
        ["The update page shows what a return loses before you confirm.", 2290, 2294, 2297],
        ["A project can name a tool that each new bench opens.", 2400],
        ["The bench header shows the issue that the bench works on.", 2401],
        ["A component can wait for another component before it starts.", 2402],
      ],
      Changed: [
        ["Component logs open inside the bench, not in a new window.", 2277],
        ["The bench card shows the component that started last.", 2410],
        ["The settings page groups its entries by project.", 2411],
        ["A tool opens in the workspace folder, not in the project folder.", 2412],
      ],
      Fixed: [
        [
          "A bench no longer stays in preparing after its database component stops.",
          2231,
          2236,
          2240,
          2243,
          2247,
          2249,
          2252,
          2255,
          2258,
          2262,
          2266,
          2270,
        ],
        ["The port of a stopped component is free again at once.", 2259],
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
