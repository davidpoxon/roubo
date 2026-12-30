import { useMemo } from "react";
import { useQueries } from "@tanstack/react-query";
import type { Bench, NotificationOrigin, RegisteredProject, TerminalSession } from "@roubo/shared";
import { useAllBenches } from "../../hooks/useBenches";
import { useProjects } from "../../hooks/useProjects";
import * as api from "../../lib/api";
import { getNotificationOrigin } from "../../lib/notifications";

/** One terminal of a bench that waits for the user. */
export interface PileWait {
  sessionId: string;
  sessionLabel: string;
  origin: NotificationOrigin;
  /** When the terminal began to wait, ISO 8601. */
  createdAt: string;
  /** The notifications that a dismissal of this wait has to dismiss. */
  notificationIds: string[];
}

/** One bench with at least one terminal that waits. */
export interface PileCard {
  /** Names the bench in the pile, because the benches of two projects can have one number. */
  key: string;
  projectId: string;
  projectName: string;
  benchId: number;
  /** The terminals that wait, the longest wait first. */
  waiting: PileWait[];
  /** When the longest wait of the bench began, ISO 8601. */
  oldestAt: string;
}

/** The terminals of a bench, as the server listed them at `readAt` (epoch ms). */
export interface SessionList {
  sessions: TerminalSession[];
  readAt: number;
}

export const benchKeyOf = ({ projectId, id }: Pick<Bench, "projectId" | "id">) =>
  `${projectId}:${id}`;

const byAge = (a: string, b: string) => Date.parse(a) - Date.parse(b);

/** "Terminal 1" of the label "Terminal 1 - My Project #2" that the server gives a session. */
const shortLabel = (label: string) => label.split(" - ")[0];

/**
 * The terminals of a bench that wait. Until the list of its terminals is known, each waiting
 * notification counts, so that a card does not wait for a second read.
 */
function waitsOf(bench: Bench, list: SessionList | undefined): PileWait[] {
  const waits = new Map<string, PileWait>();
  for (const notification of bench.notifications) {
    const { id, type, sourceSessionId, createdAt, metadata } = notification;
    if (type !== "agent-waiting" && type !== "terminal-waiting") continue;
    if (sourceSessionId === undefined) continue;
    const session = list?.sessions.find((s) => s.id === sourceSessionId);
    // A list from before the notification can lack a terminal that has started since.
    const isGone = list !== undefined && !session && list.readAt > Date.parse(createdAt);
    if (session?.status === "ended" || isGone) continue;

    const origin = getNotificationOrigin(notification);
    const known = waits.get(sourceSessionId);
    if (known) {
      known.notificationIds.push(id);
      if (origin === "hook") known.origin = origin;
      if (byAge(createdAt, known.createdAt) < 0) known.createdAt = createdAt;
      continue;
    }
    const label = session?.label ?? metadata?.label;
    waits.set(sourceSessionId, {
      sessionId: sourceSessionId,
      sessionLabel:
        typeof label === "string"
          ? shortLabel(label)
          : type === "agent-waiting"
            ? "Agent"
            : "Terminal",
      origin,
      createdAt,
      notificationIds: [id],
    });
  }
  return [...waits.values()].sort((a, b) => byAge(a.createdAt, b.createdAt));
}

/**
 * The cards of the pile: one for each bench with a terminal that waits, across all projects,
 * the longest wait first. `lists` has the terminals of each bench by its key.
 */
export function selectPile(
  benches: Bench[],
  projects: RegisteredProject[],
  lists: ReadonlyMap<string, SessionList>,
): PileCard[] {
  return benches
    .flatMap((bench) => {
      const key = benchKeyOf(bench);
      const waiting = waitsOf(bench, lists.get(key));
      if (waiting.length === 0) return [];
      const project = projects.find((p) => p.id === bench.projectId);
      return {
        key,
        projectId: bench.projectId,
        projectName: project?.config?.project?.displayName ?? bench.projectId,
        benchId: bench.id,
        waiting,
        oldestAt: waiting[0].createdAt,
      };
    })
    .sort((a, b) => byAge(a.oldestAt, b.oldestAt));
}

/**
 * The cards with `topKey` first. The card on top stays there when another one has waited
 * longer, so that the terminal in use does not change under the user. When its bench waits no
 * more, the longest wait is on top.
 */
export function withTop(cards: PileCard[], topKey: string | null): PileCard[] {
  const top = cards.find(({ key }) => key === topKey);
  return top ? [top, ...cards.filter((card) => card !== top)] : cards;
}

/** The cards of the pile, kept up to date. */
export function usePile(): PileCard[] {
  const { data: benches } = useAllBenches();
  const { data: projects } = useProjects();
  // Only a bench with a wait needs the list of its terminals.
  const waitingBenches = useMemo(
    () => (benches ?? []).filter((bench) => waitsOf(bench, undefined).length > 0),
    [benches],
  );
  const lists = useQueries({
    queries: waitingBenches.map(({ projectId, id }) => ({
      // The read of the terminal tabs, so that the two share one answer.
      queryKey: ["terminals", projectId, id],
      queryFn: () => api.fetchTerminals(projectId, id),
      refetchInterval: 5000,
    })),
    combine: (results) =>
      results.map(({ data, dataUpdatedAt }) => data && { sessions: data, readAt: dataUpdatedAt }),
  });
  return useMemo(() => {
    const byBench = new Map<string, SessionList>();
    waitingBenches.forEach((bench, i) => {
      const list = lists[i];
      if (list) byBench.set(benchKeyOf(bench), list);
    });
    return selectPile(waitingBenches, projects ?? [], byBench);
  }, [waitingBenches, projects, lists]);
}
