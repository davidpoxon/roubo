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

  it("follows a closed pane through a Retry, and forgets a close from before the launch", () => {
    const launches = new TerminalLaunches();
    launches.closePane("b");
    const launchNumber = launches.begin({ kind: "command" });
    launches.closePane("a");
    launches.created("c", { sessionId: "a" });
    launches.created("d", { sessionId: "b" });
    const place = { sessionId: "a", side: "right" } as const;
    expect(launches.placeNow(place, launchNumber)).toMatchObject({ sessionId: "c", hadPane: true });
    const other = launches.placeNow({ ...place, sessionId: "b" }, launchNumber);
    expect(other.sessionId).toBe("d");
    expect(other.hadPane).toBeFalsy();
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
    // The place of a Retry whose answer is here, before the tree has the new session.
    launches.created("d", { sessionId: "c" });
    expect(launches.paneInUse(tree)).toBe("b");
  });
});
