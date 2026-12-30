import { describe, expect, it } from "vitest";
import type { Bench, BenchNotification, TerminalSession } from "@roubo/shared";
import { makeBench, makeProject } from "../../test/projects";
import { selectPile, withTop, type SessionList } from "./pile-selector";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 9, minute)).toISOString();

/** A waiting notification of a session, raised at 9:`minute`. */
function wait(
  sessionId: string,
  minute: number,
  over: Partial<BenchNotification> = {},
): BenchNotification {
  return {
    id: `${sessionId}-${minute}`,
    type: "agent-waiting",
    priority: "action-needed",
    sourceSessionId: sessionId,
    createdAt: at(minute),
    ...over,
  };
}

const bench = (projectId: string, id: number, ...notifications: BenchNotification[]): Bench =>
  makeBench({ projectId, id, notifications });

const session = (id: string, over: Partial<TerminalSession> = {}) =>
  ({ id, label: `Terminal ${id} - Project #1`, status: "live", ...over }) as TerminalSession;

const listOf = (minute: number, ...sessions: TerminalSession[]): SessionList => ({
  sessions,
  readAt: Date.parse(at(minute)),
});

const keys = (cards: { key: string }[]) => cards.map(({ key }) => key);

describe("selectPile", () => {
  it("MBI-TC-031 has a card for each waiting bench of every project, the longest wait first", () => {
    const web = makeProject({ id: "web" });
    const benches = [
      bench("web", 1, wait("a", 5)),
      bench("web", 2),
      bench("api", 1, wait("b", 2)),
      bench("web", 3, wait("c", 9)),
    ];
    const cards = selectPile(benches, [web], new Map());
    expect(keys(cards)).toEqual(["api:1", "web:1", "web:3"]);
    expect(cards.map(({ projectName }) => projectName)).toEqual([
      "api",
      "My Project",
      "My Project",
    ]);
  });

  it("lists the waiting terminals of a bench in one card, the longest wait first", () => {
    const benches = [bench("web", 1, wait("late", 5), wait("early", 2))];
    const lists = new Map([["web:1", listOf(6, session("late"), session("early"))]]);
    expect(selectPile(benches, [], lists)).toEqual([
      expect.objectContaining({
        oldestAt: at(2),
        waiting: [
          expect.objectContaining({ sessionId: "early", sessionLabel: "Terminal early" }),
          expect.objectContaining({ sessionId: "late", sessionLabel: "Terminal late" }),
        ],
      }),
    ]);
  });

  it("leaves out a notification that is no wait of a terminal", () => {
    const benches = [
      bench("web", 1, wait("a", 1, { type: "agent-exited" })),
      bench("web", 2, wait("b", 1, { type: "bench-error", sourceSessionId: undefined })),
      bench("web", 3, wait("c", 1, { sourceSessionId: undefined })),
    ];
    expect(selectPile(benches, [], new Map())).toEqual([]);
  });

  it("has one entry for a terminal with two waiting notifications, and keeps the hook origin", () => {
    const benches = [
      bench(
        "web",
        1,
        wait("a", 5, { id: "quiet", type: "terminal-waiting" }),
        wait("a", 3, { id: "hook", metadata: { origin: "hook" } }),
      ),
    ];
    expect(selectPile(benches, [], new Map())[0].waiting).toEqual([
      expect.objectContaining({
        origin: "hook",
        createdAt: at(3),
        notificationIds: ["quiet", "hook"],
      }),
    ]);
  });

  describe("with the list of the terminals", () => {
    const benches = [bench("web", 1, wait("a", 5))];

    it.each([
      { name: "ended", list: listOf(1, session("a", { status: "ended" })) },
      { name: "gone from a list that is newer than its wait", list: listOf(6, session("b")) },
    ])("MBI-TC-039 has no card for a terminal that is $name", ({ list }) => {
      expect(selectPile(benches, [], new Map([["web:1", list]]))).toEqual([]);
    });

    it("keeps the card of a terminal that started after the list was read", () => {
      const lists = new Map([["web:1", listOf(4, session("b"))]]);
      expect(keys(selectPile(benches, [], lists))).toEqual(["web:1"]);
    });
  });

  describe("the name of a terminal before its list is known", () => {
    it.each([
      {
        name: "the label of its notification",
        over: { metadata: { label: "Shell 2 - Web #1" } },
        label: "Shell 2",
      },
      { name: "its kind, for an agent", over: {}, label: "Agent" },
      {
        name: "its kind, for a shell",
        over: { type: "terminal-waiting" as const },
        label: "Terminal",
      },
    ])("is $name", ({ over, label }) => {
      const [card] = selectPile([bench("web", 1, wait("a", 5, over))], [], new Map());
      expect(card.waiting[0].sessionLabel).toBe(label);
    });
  });
});

describe("withTop", () => {
  const cards = selectPile(
    [bench("web", 1, wait("a", 1)), bench("web", 2, wait("b", 2)), bench("web", 3, wait("c", 3))],
    [],
    new Map(),
  );

  it("puts the chosen card on top, and keeps the order of the others", () => {
    expect(keys(withTop(cards, "web:3"))).toEqual(["web:3", "web:1", "web:2"]);
  });

  it.each([null, "web:9"])("has the longest wait on top when the chosen card is %s", (top) => {
    expect(keys(withTop(cards, top))).toEqual(["web:1", "web:2", "web:3"]);
  });
});
