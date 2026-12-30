import { describe, expect, it } from "vitest";
import type { SplitTree } from "./split-layout";
import { TerminalLaunches } from "./terminal-launches";

describe("TerminalLaunches", () => {
  it("counts the pane of a session that another window closed as closed", () => {
    const launches = new TerminalLaunches();
    launches.list(["a", "b"]);
    const launchNumber = launches.begin({ kind: "command" });
    launches.list(["b"]);
    const place = { sessionId: "a", side: "right" } as const;
    expect(launches.placeNow(place, launchNumber).hadPane).toBe(true);
    expect(launches.placeNow({ ...place, sessionId: "b" }, launchNumber).hadPane).toBeFalsy();
  });

  it("knows a split of new sessions that are not in the list yet", () => {
    const launches = new TerminalLaunches();
    launches.list(["a"]);
    const tree: SplitTree = {
      version: 1,
      root: {
        type: "split",
        dir: "row",
        sizes: [0.5, 0.5],
        children: ["b", "c"].map((sessionId) => ({ type: "pane", sessionId })),
      },
    };
    expect(launches.paneInUse(tree)).toBeNull();
    launches.created("b");
    launches.created("c");
    expect(launches.paneInUse(tree)).toBe("b");
  });
});
