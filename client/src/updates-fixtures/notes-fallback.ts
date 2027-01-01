import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import selected from "./release-selected";

// The screen `notes-fallback`: nobody drafted the notes of 0.5.2, so its text is the list of
// its pull requests.

const TITLES = [
  "feat: add the jig picker to the bench header",
  "fix: free the ports of a cleared bench",
  "chore: move the workspace settings path",
];

export default {
  ...selected,
  notes: {
    "0.5.2": {
      version: "0.5.2",
      reviewed: true,
      body: TITLES.map((title) => `- ${title}`).join("\n"),
    },
  },
} satisfies UpdateScreenFixture;
