import {
  useState,
  useCallback,
  useMemo,
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Button,
  TooltipTrigger,
  Tooltip,
  MenuTrigger,
  Menu,
  MenuItem,
  Popover,
} from "react-aria-components";
import { Plus, Bot, X, ChevronDown, Columns2, OctagonAlert } from "lucide-react";
import { useTerminalSessions, useCreateTerminal, useDestroyTerminal } from "../hooks/useTerminal";
import { useJigs, useInjectJig } from "../hooks/useJigs";
import { useSettings } from "../hooks/useSettings";
import { useDismissSeenNotifications } from "../hooks/useDismissSeenNotifications";
import { useOpenWindows } from "../hooks/useOpenWindows";
import { useAgentPresets } from "../hooks/useAgentTools";
import { useProjectAgents } from "../hooks/useProjectAgents";
import { useProjectDefaultJig } from "../hooks/useProjectDefaultJig";
import Terminal from "./Terminal";
import SplitLayout from "./SplitLayout";
import TornOffPlaceholder from "./TornOffPlaceholder";
import NotificationIndicator from "./NotificationIndicator";
import AgentLaunchMenu from "./AgentLaunchMenu";
import AgentLaunchFailurePanel from "./AgentLaunchFailurePanel";
import LaunchOverridesDialog, { type LaunchOverridesSelection } from "./LaunchOverridesDialog";
import { focusRing } from "./ui/focus-ring";
import { agentLaunchBlocker, resolveLaunchTarget } from "./settings/agents/agent-launchability";
import { agentTextClass } from "./settings/agents/agent-color";
import {
  AGENT_TOOL_JIG_INHERIT,
  AGENT_TOOL_JIG_NONE,
  BUILTIN_DEFAULT_AGENT_PRESET_ID,
  GLOBAL_DEFAULT_JIG_ID,
} from "@roubo/shared";
import type {
  AgentLaunchFailure,
  JigMeta,
  BenchNotification,
  ProjectAgentState,
  ResolvedAgentPreset,
  TerminalSession,
} from "@roubo/shared";
import { ApiError } from "../lib/api";
import { isWaiting, waitingNotificationId } from "../lib/notifications";
import { facetWindowKey, showFacetWindow } from "../lib/window-mode";
import {
  hasPane,
  keepPanes,
  paneSessions,
  replacePane,
  resizeShown,
  splitPane,
  type SplitNode,
  type SplitTree,
} from "../lib/split-layout";
import { terminalLaunches, type Launch, type SessionPlace } from "../lib/terminal-launches";
import { isLeaveTerminalKey } from "../lib/leave-terminal-key";
import type { AskedSession } from "../hooks/useAskedSession";
import { useBenchViewState } from "../hooks/useBenchViewState";
import { useLayoutHydrator } from "../hooks/useLayoutHydrator";
import { useToast } from "../hooks/useToast";

/**
 * The agent a session tab belongs to. `agentPluginId` is the only carrier:
 * since #1114 every agent session is opened by an agent plugin, and a session
 * without one is a plain shell terminal.
 */
function sessionAgentId(session: TerminalSession): string | undefined {
  return session.agentPluginId;
}

/** The id of the tab of a session, by which the tab list owns it. */
const tabId = (sessionId: string) => `session-tab-${sessionId}`;

function SourceBadge({ source }: { source: JigMeta["source"] }) {
  if (source === "app") return null;
  return (
    <span className="ml-auto text-11 font-medium px-1.5 py-0.5 rounded shrink-0 bg-bg-pressed text-text-body">
      {source}
    </span>
  );
}

/**
 * The jig picker for a live session (inject into the running agent). The launch
 * path no longer routes through this menu: since #1063 a launch resolves its jig
 * from auto-inject and the chosen preset, and the split-button's chevron opens
 * `AgentLaunchMenu` instead.
 */
function JigMenu({ jigs, onSelect }: { jigs: JigMeta[]; onSelect: (id: string) => void }) {
  return (
    <Popover
      placement="bottom end"
      offset={6}
      className="animate-rise-in bg-bg-surface border border-border rounded-control shadow-elevation-0 p-1 min-w-[14rem] max-w-[18rem] max-h-72 overflow-y-auto"
    >
      <Menu onAction={(key) => onSelect(String(key))} className="outline-none">
        {jigs.map((jig) => (
          <MenuItem
            key={jig.id}
            id={jig.id}
            className={({ isFocused }) =>
              `flex flex-col gap-0.5 px-3 py-2 rounded-control cursor-default outline-none transition-colors ${
                isFocused ? "bg-bg-hover" : ""
              }`
            }
          >
            <div className="flex items-center gap-2">
              <span className="text-12 font-medium text-text-body truncate">{jig.name}</span>
              <SourceBadge source={jig.source} />
            </div>
            {jig.description && (
              <span className="text-11 text-text-secondary truncate leading-relaxed">
                {jig.description}
              </span>
            )}
          </MenuItem>
        ))}
      </Menu>
    </Popover>
  );
}

/** A launch that the server refused, and the number of launches that had begun by then. */
interface BlockedLaunch {
  launch: Launch;
  failure: AgentLaunchFailure;
  begun: number;
}

/**
 * The split with `newSessionId` in its place. A `sessionId` that is not in the split first
 * gets a pane there, on the right of `paneInUse`. When the bench has no split, `paneInUse` is
 * null, and the two sessions start a new one. A pane that the user closed since the launch
 * does not come back: the new session goes beside `paneInUse`, or shows alone.
 */
function placeSession(
  tree: SplitTree | null,
  { sessionId, side, hadPane }: SessionPlace,
  newSessionId: string,
  paneInUse: string | null,
): SplitTree | null {
  // The list can have the new session before the answer, and then a click gave it a pane.
  if (tree && hasPane(tree.root, newSessionId)) return side ? tree : withoutPane(tree, sessionId);
  const inTree = tree !== null && hasPane(tree.root, sessionId);
  if (!side) {
    return inTree ? { ...tree, root: replacePane(tree.root, sessionId, newSessionId) } : tree;
  }
  let root: SplitNode = { type: "pane", sessionId };
  let beside = sessionId;
  if (inTree) {
    root = tree.root;
  } else if (hadPane) {
    if (!tree || paneInUse === null) return tree;
    root = tree.root;
    beside = paneInUse;
  } else if (tree && paneInUse !== null) {
    root = splitPane(tree.root, paneInUse, "right", sessionId);
  }
  return { version: 1, root: splitPane(root, beside, side, newSessionId) };
}

/** The split without the pane of a session. */
function withoutPane(tree: SplitTree | null, sessionId: string): SplitTree | null {
  const root = tree && keepPanes(tree.root, (id) => id !== sessionId);
  return root === tree?.root ? tree : root && { version: 1, root };
}

/** What the pile of waiting benches shows in its top card (DESIGN.md Pile card). */
export interface PileView {
  projectId: string;
  benchId: number;
  /** The terminal that waits for the user. */
  sessionId: string;
  /** How many times the user raised the card. Each time gives its terminal the focus. */
  raises: number;
}

/** The structured failure a refused launch carries, when it carries one. */
function readLaunchFailure(err: unknown): AgentLaunchFailure | null {
  if (!(err instanceof ApiError) || !err.details || typeof err.details !== "object") return null;
  const failure = (err.details as { launchFailure?: AgentLaunchFailure }).launchFailure;
  return failure && typeof failure.message === "string" ? failure : null;
}

export default function TerminalTabs({
  projectId,
  benchId,
  projectName,
  hasAssignedIssue,
  notifications = [],
  pile,
  asked = null,
  onAskEnd,
}: {
  projectId: string;
  benchId: number;
  projectName: string;
  hasAssignedIssue: boolean;
  notifications?: BenchNotification[];
  /**
   * Set in the top card of the pile. The session of the card is then the active one, whatever
   * the user chose on the page of the bench, and that choice stays as it is.
   */
  pile?: PileView;
  /** The session that the user asked for outside this page, which becomes the active one. */
  asked?: AskedSession | null;
  /** The page shows the asked session, or it is closed, or the user chose another one. */
  onAskEnd?: () => void;
}) {
  const {
    data: sessions,
    dataUpdatedAt,
    isFetchedAfterMount,
  } = useTerminalSessions(projectId, benchId);
  const { mutateAsync: createSession } = useCreateTerminal();
  const destroyTerminal = useDestroyTerminal();
  const injectJig = useInjectJig();
  const { data: jigs } = useJigs(projectId);
  const { settings } = useSettings();
  const { addToast } = useToast();
  const { data: presetsResponse } = useAgentPresets(projectId);
  const { data: projectAgents } = useProjectAgents(projectId);
  // The project's effective default jig, so a launch carrying the
  // `GLOBAL_DEFAULT_JIG_ID` sentinel can still read that jig's agent binding.
  const { data: defaultJig } = useProjectDefaultJig(projectId);

  const availableJigs = useMemo(() => jigs ?? [], [jigs]);
  const presets = useMemo(() => presetsResponse?.presets ?? [], [presetsResponse]);
  const agents = useMemo(() => projectAgents?.agents ?? [], [projectAgents]);

  const { activeTerminalSessionId, setActiveTerminalSessionId } = useBenchViewState(
    projectId,
    benchId,
  );

  const [userSelectedTab, setUserSelectedTab] = useState<string | null>(
    () => pile?.sessionId ?? activeTerminalSessionId ?? null,
  );
  const inPile = pile !== undefined;
  // The terminal that the user chose in the card of the pile: by a raise of the card, by its
  // tab or its pane, or by its launch. The card can show another one by itself.
  const [chosenInPile, setChosenInPile] = useState(() =>
    pile && pile.raises > 0 ? pile.sessionId : null,
  );
  const [shownPile, setShownPile] = useState(pile);
  if (pile?.sessionId !== shownPile?.sessionId || pile?.raises !== shownPile?.raises) {
    setShownPile(pile);
    if (pile) {
      setUserSelectedTab(pile.sessionId);
      // A raised card goes on to the next terminal that waits by itself too.
      const isRaised = pile.raises > (shownPile?.raises ?? 0);
      setChosenInPile(isRaised ? pile.sessionId : null);
    }
  }
  /**
   * Take the tab that the user chose. An update that changes nothing stays in the queue of
   * React until the next render. When the card goes on to another terminal in that render, the
   * update would come after it and take the card back.
   */
  const chooseTab = (sessionId: string) => {
    if (sessionId === userSelectedTab) return;
    setUserSelectedTab(sessionId);
    setChosenInPile(sessionId);
  };
  const [justCreated, setJustCreated] = useState<string[]>([]);
  // A launch refused BEFORE any session existed (below-floor CLI, missing
  // binary): there is no terminal to render the error inside, so the panel takes
  // the terminal pane itself. Without this the only surface would be a toast,
  // which is exactly the silent-failure shape AP-NFR-003 rules out.
  const [blockedLaunch, setBlockedLaunch] = useState<BlockedLaunch | null>(null);
  // The per-launch override dialog (#1072). The counter is the remount key:
  // each open mounts a fresh form, so a cancelled draft is unrecoverable rather
  // than merely hidden, which is what makes "nothing is persisted" structural
  // rather than a cleanup step that can be forgotten (AP-TC-034).
  const [overridesOpen, setOverridesOpen] = useState(false);
  const [overridesKey, setOverridesKey] = useState(0);
  const currentSessions = useMemo(() => sessions ?? [], [sessions]);
  // The list can be older than the asked session. Until it has that one, or the user chooses a
  // tab, no other session is active. The choice from before stays: it holds again when the
  // asked one is closed.
  const isAskedListed = asked !== null && currentSessions.some(({ id }) => id === asked.sessionId);
  const [takenAsk, setTakenAsk] = useState<AskedSession | null>(null);
  const awaitsAsked = asked !== null && asked !== takenAsk && !isAskedListed;
  const isAskedClosed = awaitsAsked && dataUpdatedAt >= asked.askedAt;
  if (isAskedListed && asked !== takenAsk) {
    setTakenAsk(asked);
    setUserSelectedTab(asked.sessionId);
  }
  // A new session is not in the list until the list is read again. After that, a session
  // that is not in the list is gone.
  const unlisted = justCreated.filter((id) => !currentSessions.some((s) => s.id === id));
  if (unlisted.length < justCreated.length) setJustCreated(unlisted);

  // The sessions in a window of their own. A placeholder has the place of their terminal.
  const openWindows = useOpenWindows();
  const tornOff = useMemo(
    () =>
      new Set(
        currentSessions
          .map(({ id }) => id)
          .filter((id) => openWindows?.includes(facetWindowKey(projectId, benchId, id))),
      ),
    [currentSessions, openWindows, projectId, benchId],
  );

  // The split of this bench, or null with no split. A session that is gone keeps its
  // place in it, where Retry puts the new session.
  const { tree: splitTree, changeTree: changeSplitTree } = useLayoutHydrator(projectId, benchId);
  const splitRoot = useMemo(() => {
    const root =
      splitTree &&
      keepPanes(
        splitTree.root,
        (id) => justCreated.includes(id) || currentSessions.some((s) => s.id === id),
      );
    return root?.type === "split" ? root : null;
  }, [splitTree, justCreated, currentSessions]);
  const splitPanes = useMemo(() => (splitRoot ? paneSessions(splitRoot) : []), [splitRoot]);
  // The pane of the split that was in use last, or null with no split.
  const [lastPane, setLastPane] = useState<string | null>(null);
  // Derive activeTab: prefer user selection if valid. Else fall back to the pane that was in
  // use last, or the first one, so that the split shows, or to the first session with no split.
  // Until the split is known there is no fallback: an active tab counts as seen, and it would
  // be the wrong one.
  const activeTab = useMemo(() => {
    if (awaitsAsked) return null;
    if (userSelectedTab && currentSessions.some((s) => s.id === userSelectedTab)) {
      return userSelectedTab;
    }
    if (userSelectedTab && justCreated.includes(userSelectedTab)) {
      return userSelectedTab;
    }
    if (splitTree === undefined) return null;
    // The list can be older than the session of the card, which another one must not replace.
    if (userSelectedTab && userSelectedTab === pile?.sessionId) return null;
    if (splitPanes.length > 0) return splitPanes.find((id) => id === lastPane) ?? splitPanes[0];
    return currentSessions.length > 0 ? currentSessions[0].id : null;
  }, [
    awaitsAsked,
    userSelectedTab,
    justCreated,
    currentSessions,
    splitTree,
    splitPanes,
    lastPane,
    pile?.sessionId,
  ]);

  // An active session that is in no pane of the split, such as a new one, shows alone. A
  // click on a tab brings the split back.
  const shownRoot = useMemo<SplitNode | null>(() => {
    if (activeTab === null) return null;
    if (splitRoot && hasPane(splitRoot, activeTab)) return splitRoot;
    return { type: "pane", sessionId: activeTab };
  }, [splitRoot, activeTab]);

  // A session that shows alone does not change the pane that was in use last. When that pane
  // goes, the first one takes its place.
  const focusedPane =
    [activeTab, lastPane].find((id) => id !== null && splitPanes.includes(id)) ??
    splitPanes[0] ??
    null;
  if (focusedPane !== lastPane) setLastPane(focusedPane);

  // The session whose terminal gets the focus as soon as it is on the page.
  const focusNextRef = useRef<string | null>(null);
  const seenRaisesRef = useRef(0);
  const sessionElements = useRef(new Map<string, HTMLElement>());
  // xterm reads the keys from a text area.
  const terminalInput = (sessionId: string) =>
    sessionElements.current.get(sessionId)?.querySelector("textarea");
  // A torn-off session has no terminal here. Its placeholder has one control, Return.
  const focusReturn = (sessionId: string) =>
    sessionElements.current.get(sessionId)?.querySelector("button")?.focus();
  const focusReturnRef = useRef<string | null>(null);
  // The session of the placeholder that got the focus last. When the placeholder goes with the
  // focus, the terminal that takes its place gets it.
  const focusedPlaceholderRef = useRef<string | null>(null);
  useEffect(() => {
    const returned = focusedPlaceholderRef.current;
    if (returned === null || tornOff.has(returned)) return;
    focusedPlaceholderRef.current = null;
    if (document.activeElement === document.body) focusNextRef.current = returned;
  }, [tornOff]);
  /**
   * Give the focus to the terminal of a session as soon as it is on the page. The
   * placeholder of a torn-off one gets the focus in its place.
   */
  const focusSoon = (sessionId: string | null) => {
    const isTornOff = sessionId !== null && tornOff.has(sessionId);
    focusNextRef.current = isTornOff ? null : sessionId;
    focusReturnRef.current = isTornOff ? sessionId : null;
  };

  const isReady = activeTab !== null && splitTree !== undefined && openWindows !== undefined;
  useEffect(() => {
    // Before that, it is not known whether the session has a terminal here or a placeholder.
    if (!pile || !isReady || pile.raises === seenRaisesRef.current) return;
    seenRaisesRef.current = pile.raises;
    // The user can have chosen another tab since then.
    if (activeTab === pile.sessionId) focusSoon(pile.sessionId);
  });
  const endedAskRef = useRef<AskedSession | null>(null);
  useEffect(() => {
    if (!asked || asked === endedAskRef.current || !(isReady || isAskedClosed)) return;
    endedAskRef.current = asked;
    if (activeTab === asked.sessionId) focusSoon(activeTab);
    onAskEnd?.();
  });
  useEffect(() => {
    const sessionId = focusReturnRef.current;
    focusReturnRef.current = null;
    if (sessionId !== null && sessionId === activeTab && tornOff.has(sessionId)) {
      focusReturn(sessionId);
    }
  });
  useEffect(() => {
    if (focusNextRef.current === null) return;
    // The user chose another session before this one was ready.
    if (focusNextRef.current !== activeTab) {
      focusNextRef.current = null;
      return;
    }
    const input = terminalInput(activeTab);
    if (!input) return;
    focusNextRef.current = null;
    input.focus();
  });

  // Persist the chosen terminal session so it can be restored after navigation/reload.
  // Guard on sessions !== undefined to avoid clearing a valid persisted ID while the
  // initial fetch is still in flight (before sessions load, activeTab resolves to null).
  // A fallback is not stored: on the next load it would count as chosen, and hide a split
  // that came since then.
  const chosenTab = activeTab === userSelectedTab ? activeTab : null;
  useEffect(() => {
    if (sessions !== undefined && !inPile && !awaitsAsked) {
      setActiveTerminalSessionId(chosenTab);
    }
  }, [chosenTab, sessions, setActiveTerminalSessionId, inPile, awaitsAsked]);

  // The user sees a torn-off session in its own window, which takes care of its notifications.
  const seenSession = openWindows && activeTab && !tornOff.has(activeTab) ? activeTab : null;
  // A wait is not seen in the pile. Nothing is seen of a terminal that the user did not choose,
  // because its card goes away when its agent exits.
  const isUnchosen = inPile && activeTab !== chosenInPile;
  const seenNotifications = useMemo(
    () => (inPile ? notifications.filter((n) => !isUnchosen && !isWaiting(n)) : notifications),
    [inPile, isUnchosen, notifications],
  );
  useDismissSeenNotifications(projectId, benchId, seenSession, seenNotifications);

  const queryClient = useQueryClient();
  const [launches] = useState(() => terminalLaunches(queryClient, `${projectId}:${benchId}`));
  const lastShownLaunchRef = useRef(0);
  const blockedLaunchRef = useRef<BlockedLaunch | null>(null);
  const mountedRef = useRef(false);

  const showBlockedLaunch = useCallback(
    (blocked: BlockedLaunch | null) => {
      blockedLaunchRef.current = blocked;
      launches.canRepeat(blocked?.launch ?? null);
      setBlockedLaunch(blocked);
    },
    [launches],
  );

  useEffect(() => {
    launches.focusPane(focusedPane);
  }, [launches, focusedPane]);
  // A list from before the user left the bench can lack a session of another window.
  useEffect(() => {
    launches.list(isFetchedAfterMount ? currentSessions.map(({ id }) => id) : null);
  }, [launches, currentSessions, isFetchedAfterMount]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // The panel goes with the view. An answer that comes later must not touch the next one.
      blockedLaunchRef.current = null;
      launches.canRepeat(null);
      launches.list(null);
    };
  }, [launches]);

  const showNewSession = useCallback(
    (launchNumber: number, sessionId: string, place?: SessionPlace) => {
      // The panel of a launch that ran beside this one stays: the user has not seen it yet.
      const blocked = blockedLaunchRef.current;
      if (blocked && launchNumber > blocked.begun) showBlockedLaunch(null);
      launches.created(sessionId, place);
      setJustCreated((ids) => [...ids, sessionId]);
      if (place) {
        changeSplitTree((tree) => {
          // A Retry goes in the place that it was for. The session of a split can have changed.
          const now = place.side ? launches.placeNow(place, launchNumber) : place;
          return placeSession(tree, now, sessionId, launches.paneInUse(tree));
        });
      }
      // The session of the latest launch is the active one, also when its answer came first.
      if (launchNumber < lastShownLaunchRef.current) return;
      lastShownLaunchRef.current = launchNumber;
      setUserSelectedTab(sessionId);
      setChosenInPile(sessionId);
      if (place?.side) focusNextRef.current = sessionId;
    },
    [launches, changeSplitTree, showBlockedLaunch],
  );

  /**
   * Show a refused launch in the panel (AP-TC-058, AP-TC-071), or in a toast when it carries
   * no structured failure. It is a toast too when the panel cannot show it: the user left the
   * bench, or the panel has the failure of a launch that ran beside this one. In the pile it is
   * both: the card can leave as soon as the launch has ended, and the panel goes with it.
   */
  const showRefusal = useCallback(
    (launchNumber: number, launch: Launch, err: unknown) => {
      const failure = readLaunchFailure(err);
      const blocked = blockedLaunchRef.current;
      if (failure && mountedRef.current && !(blocked && launchNumber <= blocked.begun)) {
        showBlockedLaunch({ launch, failure, begun: launches.count });
        if (!inPile) return;
      }
      const fallback =
        launch.kind === "agent"
          ? "Agent session could not be started"
          : "Terminal could not be started";
      addToast(failure?.message ?? (err instanceof Error ? err.message : fallback));
    },
    [launches, addToast, showBlockedLaunch, inPile],
  );

  const startLaunch = useCallback(
    (launch: Launch) => {
      const { jigId, place } = launch;
      const launchNumber = launches.begin(launch);
      const request =
        launch.kind === "command"
          ? { command: launch.command }
          : {
              agentPluginId: launch.agentPluginId,
              ...(launch.presetOverrides && { presetOverrides: launch.presetOverrides }),
              ...(launch.perLaunchOverrides && { perLaunchOverrides: launch.perLaunchOverrides }),
            };
      // The promise belongs to this request. A callback of `mutate` runs only for the latest
      // request, and only while the component is on the page.
      createSession({ projectId, benchId, jigId, ...request }).then(
        ({ sessionId }) => {
          launches.end(launchNumber);
          showNewSession(launchNumber, sessionId, place);
          if (launch.kind === "command") return;
          // AP-TC-017 S001-O03: the toast names the agent that actually
          // resolved, not the button that was pressed, so a default-bound
          // launch says which agent the default currently is.
          //
          // AP-TC-028 S003-O02 asks it to say the launch carried one-off
          // overrides as well, because that is the one thing about the
          // session a user cannot read back anywhere: the draft is transient
          // by design and no screen keeps it. The suffix is conditioned on a
          // NON-EMPTY draft rather than on the dialog having been used, since
          // a dialog launch that overrode nothing resolves exactly as the
          // plain one did and should not claim otherwise.
          const hasPerLaunch = Object.keys(launch.perLaunchOverrides ?? {}).length > 0;
          addToast(
            hasPerLaunch
              ? `${launch.agentName} session started with overrides`
              : `${launch.agentName} session started`,
          );
        },
        (err: unknown) => {
          launches.end(launchNumber);
          showRefusal(launchNumber, launch, err);
        },
      );
    },
    [projectId, benchId, launches, createSession, addToast, showNewSession, showRefusal],
  );

  const handleCreate = useCallback(
    (command?: string, place?: SessionPlace) => startLaunch({ kind: "command", command, place }),
    [startLaunch],
  );

  const launchAgent = useCallback(
    (launch: Omit<Extract<Launch, { kind: "agent" }>, "kind">) =>
      startLaunch({ kind: "agent", ...launch }),
    [startLaunch],
  );

  /**
   * Which jig an agent launch carries. Auto-inject decides the baseline, and a
   * preset's own `jig` field
   * then overrides it: the two `__inherit__` / `__none__` sentinels mean "keep
   * the baseline" and "explicitly none", and anything else names a jig.
   */
  const resolveLaunchJigId = useCallback(
    (presetJig?: string) => {
      const autoInject = settings?.jigs?.autoInject ?? true;
      const baseline =
        autoInject && hasAssignedIssue
          ? (settings?.jigs?.defaultJigId ?? GLOBAL_DEFAULT_JIG_ID)
          : undefined;
      if (presetJig === undefined || presetJig === AGENT_TOOL_JIG_INHERIT) return baseline;
      if (presetJig === AGENT_TOOL_JIG_NONE) return undefined;
      return presetJig;
    },
    [settings, hasAssignedIssue],
  );

  /**
   * The jig a launch will actually run, for the purpose of reading its agent
   * binding. `resolveLaunchJigId` may yield the `GLOBAL_DEFAULT_JIG_ID`
   * sentinel, which only the host expands, so the project's resolved default
   * stands in for it here.
   */
  const jigForLaunch = useCallback(
    (jigId: string | undefined): JigMeta | undefined => {
      if (!jigId) return undefined;
      const id = jigId === GLOBAL_DEFAULT_JIG_ID ? defaultJig?.jigId : jigId;
      return id === undefined ? undefined : availableJigs.find((jig) => jig.id === id);
    },
    [availableJigs, defaultJig],
  );

  /**
   * What a preset would launch under a GIVEN jig. A jig's own agent binding
   * beats the default agent, so the answer only holds against the jig the
   * launch really carries, and that jig is the one thing the launch surfaces
   * disagree about (see the two resolvers below).
   */
  const targetForJig = useCallback(
    (preset: ResolvedAgentPreset, jigId: string | undefined) => {
      const boundId = jigForLaunch(jigId)?.agentPluginId;
      return resolveLaunchTarget(
        preset,
        agents,
        boundId ? agents.find((agent) => agent.id === boundId) : undefined,
      );
    },
    [agents, jigForLaunch],
  );

  /**
   * What a preset would actually launch, resolved through the jig it would
   * carry (AP-FR-006, AP-TC-038). One function behind the menu row, the
   * split-button and the launch handler, so all three always agree about the
   * agent, the summary and the disabled state.
   */
  const targetFor = useCallback(
    (preset: ResolvedAgentPreset) => targetForJig(preset, resolveLaunchJigId(preset.jig)),
    [targetForJig, resolveLaunchJigId],
  );

  /**
   * The same question for the overrides dialog, whose launch carries the
   * bench's own jig baseline rather than the selected preset's jig (issue
   * #1086). Reusing `targetFor` there would point the dialog's Agent select at
   * an agent bound by a jig the session never runs under.
   */
  const overridesTargetFor = useCallback(
    (preset: ResolvedAgentPreset) => targetForJig(preset, resolveLaunchJigId()),
    [targetForJig, resolveLaunchJigId],
  );

  const handleLaunchPreset = useCallback(
    (preset: ResolvedAgentPreset) => {
      const jigId = resolveLaunchJigId(preset.jig);
      const target = targetFor(preset);
      // An unresolved preset, or one bound to an agent that cannot launch, never
      // starts a session (AP-TC-032, AP-TC-033, AP-TC-038). The menu already
      // disables it; this is the guard for the primary segment, whose preset can
      // go unresolved between renders.
      if (target.blocked || !target.agentPluginId) {
        addToast(target.blocked?.message ?? `${preset.name} cannot launch right now.`);
        return;
      }
      launchAgent({
        agentPluginId: target.agentPluginId,
        agentName: target.agentName,
        jigId,
        ...(Object.keys(preset.params).length > 0 && { presetOverrides: preset.params }),
      });
    },
    [launchAgent, resolveLaunchJigId, targetFor, addToast],
  );

  const handleLaunchAgentPlugin = useCallback(
    (agent: ProjectAgentState) => {
      const blocked = agentLaunchBlocker(agent);
      if (blocked) {
        addToast(blocked.message);
        return;
      }
      launchAgent({
        agentPluginId: agent.id,
        agentName: agent.name,
        jigId: resolveLaunchJigId(),
      });
    },
    [launchAgent, resolveLaunchJigId, addToast],
  );

  const handleOpenOverrides = useCallback(() => {
    setOverridesKey((key) => key + 1);
    setOverridesOpen(true);
  }, []);

  /**
   * Launch the dialog's draft as the transient top layer (AP-FR-010, AP-FR-011).
   * The draft is sent with the request and nowhere else, so neither a cancelled
   * nor a launched one-off value reaches app or project configuration
   * (AP-TC-034).
   */
  const handleLaunchWithOverrides = useCallback(
    (selection: LaunchOverridesSelection) => {
      setOverridesOpen(false);
      launchAgent({
        agentPluginId: selection.agentPluginId,
        agentName: selection.agentName,
        // An ad-hoc launch carries the bench's own jig baseline. The dialog's
        // preset selection contributes params only (#1085): adopting the
        // selected preset's own jig would change how the layers combine, not
        // which preset feeds layer three, so it is deliberately left alone.
        // The dialog resolves its own targets through this same baseline
        // (`overridesTargetFor`), so its Agent select names the agent this
        // launch really starts (#1086).
        jigId: resolveLaunchJigId(),
        ...(selection.presetOverrides !== undefined && {
          presetOverrides: selection.presetOverrides,
        }),
        ...(Object.keys(selection.perLaunchOverrides).length > 0 && {
          perLaunchOverrides: selection.perLaunchOverrides,
        }),
      });
    },
    [launchAgent, resolveLaunchJigId],
  );

  /** The session of the pane after the one of this session, or before it at the end. */
  const paneBeside = useCallback(
    (sessionId: string): string | undefined => {
      const panes = shownRoot ? paneSessions(shownRoot) : [];
      const at = panes.indexOf(sessionId);
      return panes[at + 1] ?? panes[at - 1];
    },
    [shownRoot],
  );

  const handleDestroy = useCallback(
    (sessionId: string) => {
      destroyTerminal.mutate({ projectId, benchId, sessionId });
      if (activeTab === sessionId) {
        const other = currentSessions.find((s) => s.id !== sessionId);
        setUserSelectedTab(paneBeside(sessionId) ?? focusedPane ?? other?.id ?? null);
        if (chosenInPile !== null) setChosenInPile(null);
      }
    },
    [
      projectId,
      benchId,
      destroyTerminal,
      activeTab,
      currentSessions,
      paneBeside,
      focusedPane,
      chosenInPile,
    ],
  );

  const closePane = (sessionId: string) => {
    launches.closePane(sessionId);
    changeSplitTree((tree) => withoutPane(tree, sessionId));
  };

  /** End a session for good. A Retry keeps the place of its session in the split. */
  const handleClose = (sessionId: string) => {
    handleDestroy(sessionId);
    closePane(sessionId);
    // Its window would close by itself only once its page has read the sessions again.
    if (tornOff.has(sessionId)) closeFacetWindow(sessionId).catch(() => undefined);
  };

  const closeFacetWindow = async (sessionId: string) =>
    window.roubo?.closeWindow(facetWindowKey(projectId, benchId, sessionId));

  /** Give a terminal its own window, or bring that window to the front. */
  const handleTearOff = (sessionId: string) => {
    showFacetWindow(projectId, benchId, sessionId).catch(() =>
      addToast("The window could not be opened"),
    );
  };

  /** Close the window of a terminal. The terminal comes back once that window is gone. */
  const handleReturn = async (sessionId: string) => {
    focusNextRef.current = sessionId;
    try {
      await closeFacetWindow(sessionId);
    } catch (err) {
      addToast("The window could not be closed");
      throw err;
    }
  };

  /**
   * Save the sizes of the panes on the page. The split can have more places than these: that
   * of a Retry which waits, and that of a session which another window just opened. They stay.
   * Only the place of a refused Retry that the user cannot repeat goes.
   */
  const handleResize = (shown: SplitNode) =>
    changeSplitTree((tree) => {
      const root = tree && keepPanes(tree.root, (id) => !launches.isLeftOver(id));
      return root && { version: 1, root: resizeShown(root, shown) };
    });

  /**
   * Show the session of a tab, and give the focus to its terminal, or to the placeholder of a
   * torn-off one. With no split, it takes the place of the one that shows. With a split, a
   * session that has no pane gets one first, beside the pane that was in use last.
   */
  const handleSelectTab = (sessionId: string) => {
    setTakenAsk(asked);
    chooseTab(sessionId);
    if (sessionId !== chosenInPile) setChosenInPile(sessionId);
    if (splitRoot && !hasPane(splitRoot, sessionId) && focusedPane !== null) {
      const place: SessionPlace = { sessionId: focusedPane, side: "right" };
      changeSplitTree((tree) => placeSession(tree, place, sessionId, focusedPane));
    } else if (sessionId === activeTab) {
      // Nothing changes on the page, so no render gives the focus.
      if (tornOff.has(sessionId)) focusReturn(sessionId);
      else terminalInput(sessionId)?.focus();
      return;
    }
    focusSoon(sessionId);
  };

  const tabStripRef = useRef<HTMLDivElement>(null);
  /**
   * The keys of a tab. An arrow key moves only the focus, because the selection of a tab can
   * put its session into the split.
   */
  const handleTabKey = (event: ReactKeyboardEvent<HTMLElement>, sessionId: string) => {
    // The key that left the terminal repeats here while the user holds it. A browser has a
    // command on it, such as the search for the text before.
    if (isLeaveTerminalKey(event)) event.preventDefault();
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === "Enter" || event.key === " ") {
      // The terminal can get the focus now, and would then take this key as input. It leaves
      // out the repeats of the key itself (see `pressedHere` in Terminal).
      event.preventDefault();
      handleSelectTab(sessionId);
      return;
    }
    const tabs = [...(tabStripRef.current?.querySelectorAll<HTMLElement>("[role=tab]") ?? [])];
    const at = tabs.indexOf(event.currentTarget);
    const target = {
      ArrowLeft: tabs.at(at - 1),
      ArrowRight: tabs[(at + 1) % tabs.length],
      Home: tabs[0],
      End: tabs.at(-1),
    }[event.key];
    if (!target) return;
    event.preventDefault();
    target.focus();
  };

  /** Close the pane of a session. The session goes on, and only its tab is left. */
  const handleToTab = (sessionId: string) => {
    const next = activeTab === sessionId ? (paneBeside(sessionId) ?? null) : activeTab;
    closePane(sessionId);
    setUserSelectedTab(next);
    if (next !== activeTab && chosenInPile !== null) setChosenInPile(null);
    // The menu that had the focus goes with the pane.
    focusSoon(next);
  };

  /**
   * Retry a session that spawned and then died: the dead tab goes away and the
   * same launch re-runs, so Retry never leaves the failed session behind. An
   * agent session relaunches through the agent pipeline, since that is the only
   * path that re-runs the version gate and the descriptor resolution.
   */
  const handleRetrySession = useCallback(
    (session: { id: string; command?: string; agentPluginId?: string }) => {
      handleDestroy(session.id);
      if (session.agentPluginId) {
        const agent = agents.find((candidate) => candidate.id === session.agentPluginId);
        launchAgent({
          agentPluginId: session.agentPluginId,
          agentName: agent?.name ?? session.agentPluginId,
          place: { sessionId: session.id },
        });
        return;
      }
      handleCreate(session.command, { sessionId: session.id });
    },
    [agents, handleDestroy, handleCreate, launchAgent],
  );

  const handleInjectJig = useCallback(
    (jigId: string) => {
      injectJig.mutate({
        projectId,
        benchId,
        jigId: jigId,
        sessionId: activeTab ?? undefined,
      });
    },
    [projectId, benchId, injectJig, activeTab],
  );

  // Extract the short label: "Terminal 1", or "<Agent name> 1" for an agent
  // session, whose label the server builds from the plugin's own manifest name.
  // The server's label format is `<name> <index> - <project> #<bench>`, so the
  // leading segment is the whole answer and no name needs to be known here.
  const shortLabel = (label: string) => label.split(" - ")[0];

  void projectName; // Used by server to generate labels

  // The primary segment fires the built-in default-agent preset rather than
  // resolving the default itself: the server already resolves that preset to an
  // agent plugin id and a display name, so there is one resolution path, not
  // two that can disagree (AP-TC-017). The target is resolved through the same
  // path the press takes, so the label, the tooltip and the disabled state all
  // describe the agent that would actually start.
  const defaultPreset = presets.find((preset) => preset.id === BUILTIN_DEFAULT_AGENT_PRESET_ID);
  const primaryTarget = defaultPreset ? targetFor(defaultPreset) : undefined;
  const primaryLabel = primaryTarget?.agentName ?? "Agent";
  const primaryDisabled = primaryTarget === undefined || primaryTarget.blocked !== null;
  const primaryTooltip = primaryTarget?.blocked
    ? primaryTarget.blocked.message
    : `Launch ${primaryLabel}`;

  const launchMenu = (
    <AgentLaunchMenu
      presets={presets}
      agents={agents}
      resolveTarget={targetFor}
      onLaunchPreset={handleLaunchPreset}
      onLaunchAgent={handleLaunchAgentPlugin}
      onLaunchWithOverrides={handleOpenOverrides}
    />
  );

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* Per-launch overrides (#1072). Keyed so each open is a fresh form. */}
      {overridesOpen && (
        <LaunchOverridesDialog
          key={overridesKey}
          isOpen
          agents={agents}
          presets={presets}
          resolveTarget={overridesTargetFor}
          initialPresetId={defaultPreset?.id ?? null}
          onCancel={() => setOverridesOpen(false)}
          onLaunch={handleLaunchWithOverrides}
        />
      )}

      {/* Tab bar */}
      <div className="flex items-center border-b border-border shrink-0">
        {/* A tab list can hold only tabs. So it owns the tabs by their ids, and the Close
            button beside each tab stays out of it. */}
        {currentSessions.length > 0 && (
          <div
            role="tablist"
            aria-label="Terminal sessions"
            aria-owns={currentSessions.map(({ id }) => tabId(id)).join(" ")}
          />
        )}
        <div ref={tabStripRef} className="flex items-center gap-0.5 overflow-x-auto px-1 py-1">
          {currentSessions.map((session) => (
            <div
              key={session.id}
              className={`group relative shrink-0 rounded-md text-12 cursor-default transition-colors ${
                session.status === "ended"
                  ? activeTab === session.id
                    ? "bg-bg-pressed text-text-body"
                    : "text-text-secondary hover:text-text-primary hover:bg-bg-hover"
                  : activeTab === session.id
                    ? "bg-bg-pressed text-text-primary"
                    : "text-text-secondary hover:text-text-primary hover:bg-bg-hover"
              }`}
            >
              {/* The padding on the right is the place of the Close button. */}
              <div
                id={tabId(session.id)}
                role="tab"
                tabIndex={0}
                aria-selected={activeTab === session.id}
                className={`flex items-center gap-1.5 pl-3 pr-9 py-1.5 rounded-md ${focusRing}`}
                onClick={() => handleSelectTab(session.id)}
                onKeyDown={(event) => handleTabKey(event, session.id)}
              >
                {sessionAgentId(session) !== undefined && (
                  <Bot
                    size={12}
                    data-testid="session-agent-icon"
                    className={`shrink-0 ${agentTextClass(sessionAgentId(session))}`}
                  />
                )}
                <span className="whitespace-nowrap">{shortLabel(session.label)}</span>
                {splitRoot && hasPane(splitRoot, session.id) && (
                  <Columns2 size={12} role="img" aria-label="In split" className="shrink-0" />
                )}
                {session.unexpectedExit && (
                  <OctagonAlert
                    size={12}
                    role="img"
                    aria-label="Ended unexpectedly"
                    data-testid="session-unexpected-exit-icon"
                    className="shrink-0 text-danger-text"
                  />
                )}
                {(activeTab !== session.id || tornOff.has(session.id)) && (
                  <NotificationIndicator
                    notifications={notifications.filter((n) => n.sourceSessionId === session.id)}
                  />
                )}
              </div>
              <Button
                aria-label={`Close ${shortLabel(session.label)}`}
                onPress={() => handleClose(session.id)}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-control opacity-0 group-hover:opacity-100 data-[focus-visible]:opacity-100 hover:bg-bg-pressed hover:text-text-primary transition-opacity outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                <X size={12} />
              </Button>
            </div>
          ))}
        </div>

        <div className="flex items-center gap-0.5 ml-auto px-2 shrink-0">
          {/* Jig picker: only shown when there are active sessions */}
          {currentSessions.length > 0 && availableJigs.length > 0 && (
            <MenuTrigger>
              <TooltipTrigger delay={500}>
                <Button
                  aria-label="Inject jig"
                  className="flex items-center gap-1 px-2 py-1.5 rounded-control text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  <Bot size={14} className="text-text-secondary" />
                  <ChevronDown size={12} className="text-text-secondary" />
                </Button>
                <Tooltip className="bg-bg-inverse text-text-on-inverse text-12 px-3 py-1.5 rounded-control shadow-elevation-0">
                  Inject jig
                </Tooltip>
              </TooltipTrigger>
              <JigMenu jigs={availableJigs} onSelect={handleInjectJig} />
            </MenuTrigger>
          )}

          <TooltipTrigger delay={500}>
            <Button
              aria-label="New terminal"
              onPress={() => handleCreate()}
              className="p-1.5 rounded-control text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              <Plus size={14} />
            </Button>
            <Tooltip className="bg-bg-inverse text-text-on-inverse text-12 px-3 py-1.5 rounded-control shadow-elevation-0">
              New terminal
            </Tooltip>
          </TooltipTrigger>

          {/* Agent split-button: primary segment launches the default agent,
              chevron opens the grouped launch menu (AP-FR-007, #1063). */}
          <div className="flex items-stretch">
            <TooltipTrigger delay={500}>
              <Button
                aria-label={`Launch ${primaryLabel}`}
                isDisabled={primaryDisabled}
                onPress={() => defaultPreset && handleLaunchPreset(defaultPreset)}
                className="flex items-center p-1.5 rounded-l-control text-text-secondary hover:text-text-primary hover:bg-bg-hover disabled:opacity-40 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                <Bot size={14} />
              </Button>
              <Tooltip className="bg-bg-inverse text-text-on-inverse text-12 px-3 py-1.5 rounded-control shadow-elevation-0">
                {primaryTooltip}
              </Tooltip>
            </TooltipTrigger>
            <MenuTrigger>
              <Button
                aria-label="Choose launch option"
                className="flex items-center px-1 py-1.5 text-text-secondary rounded-r-control border-l border-border hover:text-text-primary hover:bg-bg-hover transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                <ChevronDown size={12} />
              </Button>
              {launchMenu}
            </MenuTrigger>
          </div>
        </div>
      </div>

      {/* Terminal content. While sessions exist the well paints terminal-ground,
          the role the xterm theme.background in Terminal.tsx reads, so its host
          padding shows no rim in either theme. */}
      <div
        className={`relative flex-1 rounded-b-lg overflow-hidden ${
          currentSessions.length === 0 ? "bg-bg-base" : "bg-terminal-ground"
        }`}
      >
        {blockedLaunch && (
          <AgentLaunchFailurePanel
            failure={blockedLaunch.failure}
            onRetry={() => startLaunch(blockedLaunch.launch)}
          />
        )}
        {currentSessions.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full gap-4">
            <p className="text-13 text-text-secondary">No terminal sessions</p>
            <div className="flex items-center gap-2">
              <Button
                onPress={() => handleCreate()}
                className="flex items-center gap-1.5 px-3 py-1.5 text-12 font-medium border border-border-strong bg-bg-surface text-text-secondary hover:bg-bg-hover hover:text-text-primary rounded-control transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                <Plus size={12} />
                New Terminal
              </Button>
              {/* The same split-button as the tab bar, in the empty state. */}
              <div className="flex items-stretch">
                <Button
                  isDisabled={primaryDisabled}
                  onPress={() => defaultPreset && handleLaunchPreset(defaultPreset)}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-12 font-medium text-on-accent bg-accent not-disabled:hover:bg-accent-hover disabled:opacity-40 rounded-l-control transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg-base not-disabled:active:bg-accent-active"
                >
                  <Bot size={12} />
                  {primaryLabel}
                </Button>
                <MenuTrigger>
                  <Button
                    aria-label="Choose launch option"
                    className="flex items-center px-1.5 py-1.5 text-on-accent bg-accent not-disabled:hover:bg-accent-hover not-disabled:active:bg-accent-active rounded-r-control border-l border-on-accent/20 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg-base"
                  >
                    <ChevronDown size={12} />
                  </Button>
                  {launchMenu}
                </MenuTrigger>
              </div>
            </div>
          </div>
        ) : splitTree === undefined || openWindows === undefined ? null : (
          <SplitLayout
            root={shownRoot}
            sessions={currentSessions.map(({ id, label }) => ({ id, label: shortLabel(label) }))}
            activeSessionId={activeTab}
            tornOff={tornOff}
            onChange={handleResize}
            onSplit={(sessionId, side) => {
              const hadPane = splitRoot !== null && hasPane(splitRoot, sessionId);
              handleCreate(undefined, { sessionId, side, hadPane });
            }}
            onTearOff={window.roubo && handleTearOff}
            onToTab={handleToTab}
            renderSession={(sessionId) => {
              const session = currentSessions.find(({ id }) => id === sessionId);
              return (
                session && (
                  <div
                    ref={(element) => {
                      if (element) sessionElements.current.set(sessionId, element);
                      else sessionElements.current.delete(sessionId);
                    }}
                    className="h-full w-full"
                    onFocus={() => {
                      chooseTab(sessionId);
                      focusedPlaceholderRef.current = tornOff.has(sessionId) ? sessionId : null;
                    }}
                  >
                    {tornOff.has(sessionId) ? (
                      <TornOffPlaceholder
                        label={shortLabel(session.label)}
                        onReturn={() => handleReturn(sessionId)}
                      />
                    ) : (
                      <Terminal
                        sessionId={sessionId}
                        active={activeTab === sessionId}
                        isShownByPile={inPile}
                        // The active tab has no dot, so the pane is the only surface for the
                        // wait of the session that the user is looking at (#1119).
                        waitingNotificationId={waitingNotificationId(notifications, sessionId)}
                        onRetry={() => handleRetrySession(session)}
                        // The controls of the panes come after the tabs, so Tab goes on to them.
                        onLeave={() => document.getElementById(tabId(sessionId))?.focus()}
                      />
                    )}
                  </div>
                )
              );
            }}
          />
        )}
      </div>
    </div>
  );
}
