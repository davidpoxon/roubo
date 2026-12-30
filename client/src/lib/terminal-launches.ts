import type { QueryClient } from "@tanstack/react-query";
import { paneSessions, type SplitSide, type SplitTree } from "./split-layout";

/** Where a new session goes: beside the pane of a session, or with no `side` in its place. */
export interface SessionPlace {
  sessionId: string;
  side?: SplitSide;
  /** The session was in the split at the launch. When it is not there now, the user closed its pane. */
  hadPane?: boolean;
}

/** What the user started, so that Retry can start the same thing again (AP-TC-075). */
export type Launch = { jigId?: string; place?: SessionPlace } & (
  | { kind: "command"; command?: string }
  | {
      kind: "agent";
      agentPluginId: string;
      agentName: string;
      presetOverrides?: Record<string, unknown>;
      perLaunchOverrides?: Record<string, unknown>;
    }
);

/**
 * What this page knows of the launches and the sessions of a bench. Launches overlap, and an
 * answer can come after the user left the bench, or is back on it, so this outlives a view.
 */
export class TerminalLaunches {
  /** The number of launches that have begun. The latest one has this number. */
  count = 0;
  /** The pane that was in use last, or null with no split. */
  #focusedPane: string | null = null;
  readonly #pending = new Map<number, Launch>();
  /** The launch that the failure panel can repeat. */
  #repeatable: Launch | null = null;
  /** The sessions of the bench, or null while no view has read the list. */
  #listed: ReadonlySet<string> | null = null;
  readonly #seen = new Set<string>();
  /** The new sessions that are not in the list yet. */
  readonly #created = new Set<string>();
  /** Each session that a Retry replaced, with the new one. */
  readonly #replaced = new Map<string, string>();
  /** The sessions whose pane the user closed, with the number of launches of that moment. */
  readonly #closed = new Map<string, number>();

  begin(launch: Launch): number {
    this.count += 1;
    this.#pending.set(this.count, launch);
    return this.count;
  }

  end(launchNumber: number): void {
    this.#pending.delete(launchNumber);
  }

  canRepeat(launch: Launch | null): void {
    this.#repeatable = launch;
  }

  created(sessionId: string, place?: SessionPlace): void {
    if (!this.#listed?.has(sessionId)) this.#created.add(sessionId);
    if (place && !place.side) this.#replaced.set(place.sessionId, sessionId);
  }

  list(sessionIds: string[] | null): void {
    this.#listed = sessionIds && new Set(sessionIds);
    for (const id of sessionIds ?? []) {
      this.#seen.add(id);
      this.#created.delete(id);
    }
  }

  closePane(sessionId: string): void {
    this.#closed.set(sessionId, this.count);
  }

  focusPane(sessionId: string | null): void {
    this.#focusedPane = sessionId;
  }

  /** Whether a Retry that runs, or that the user can repeat, puts a new session in this place. */
  #isRetried(sessionId: string): boolean {
    return [...this.#pending.values(), this.#repeatable].some(
      (launch) => launch?.place?.sessionId === sessionId && !launch.place.side,
    );
  }

  /**
   * Whether the session was in the list and is not there now, and no Retry needs its place. A
   * session that was never in the list can be one that another window just opened.
   */
  isGone(sessionId: string): boolean {
    const listed = this.#listed?.has(sessionId) ?? true;
    return !listed && this.#seen.has(sessionId) && !this.#isRetried(sessionId);
  }

  /** The place of a launch in the split of this moment. */
  placeNow(place: SessionPlace, launchNumber: number): SessionPlace {
    let { sessionId } = place;
    for (let next; (next = this.#replaced.get(sessionId)) !== undefined;) sessionId = next;
    const closed = (this.#closed.get(sessionId) ?? -1) >= launchNumber || this.isGone(sessionId);
    return { ...place, sessionId, hadPane: place.hadPane || closed };
  }

  /**
   * The pane beside which a session that is not in the split goes, or null with no split: a
   * saved tree whose sessions are gone, all or all but one, is no split.
   */
  paneInUse(tree: SplitTree | null): string | null {
    const panes = (tree ? paneSessions(tree.root) : []).filter(
      (id) =>
        this.#listed === null ||
        this.#listed.has(id) ||
        this.#created.has(id) ||
        this.#isRetried(id),
    );
    if (panes.length < 2) return null;
    return panes.find((id) => id === this.#focusedPane) ?? panes[0];
  }
}

const launchesOf = new WeakMap<QueryClient, Map<string, TerminalLaunches>>();

/** The launches of a bench, which the page keeps as long as its query client. */
export function terminalLaunches(client: QueryClient, benchKey: string): TerminalLaunches {
  const benches = launchesOf.get(client) ?? new Map<string, TerminalLaunches>();
  launchesOf.set(client, benches);
  const launches = benches.get(benchKey) ?? new TerminalLaunches();
  benches.set(benchKey, launches);
  return launches;
}
