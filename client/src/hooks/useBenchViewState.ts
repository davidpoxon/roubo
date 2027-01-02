import { useState, useCallback } from "react";
import { windowKey } from "../lib/window-mode";

// All windows of the desktop app share one localStorage, and each window keeps its own
// view of a bench. So a window of a bench has a store of its own, under its window key.
function storageKey(): string {
  const key = windowKey();
  return key === "main" ? "roubo-bench-view-state" : `roubo-bench-view-state:${key}`;
}

// `delivery` is the Spec Bench's tab: BenchDetail offers it only on a bench whose
// variant is `specbench`, so a persisted `delivery` on any other bench falls back
// to that bench's default tab.
export type BenchTabId = "components" | "terminal" | "info" | "testbench" | "delivery";

type BenchViewEntry = {
  activeTab?: BenchTabId;
  activeTerminalSessionId?: string;
  // TestBench case-list collapse (#525). Persisted per bench so reclaiming
  // horizontal space for the case-detail pane survives navigation and reload.
  testbenchCaseListCollapsed?: boolean;
  // TestBench Cases/Batches view (#842). Persisted per bench so the active view
  // survives tab and bench navigation. Left undefined until the user picks a
  // view; an unset value is the first-visit signal the panel reads to default
  // to Batches.
  testbenchViewMode?: "cases" | "batches";
  // BenchDetail header collapse (#809). Persisted per bench so reclaiming
  // vertical space (hiding metadata + tabs, keeping the title row + actions)
  // survives navigation and reload.
  headerCollapsed?: boolean;
  // Spec Bench delivery map view (SB-FR-010). Persisted per bench so the last
  // chosen graph or list view is restored on reload; unset reads as the graph.
  deliveryMapView?: "graph" | "list";
  // Spec Bench delivery graph layout (#1656): where the nodes were when the
  // operator last dropped one, and which nodes the operator placed. Persisted
  // per bench so a dragged node stays put across reloads; unset reads as the
  // computed layout.
  deliveryGraphLayout?: {
    positions: Record<string, { x: number; y: number }>;
    pinned: string[];
  };
};
type BenchViewStore = Record<string, BenchViewEntry>;

function readStore(): BenchViewStore {
  try {
    const raw = localStorage.getItem(storageKey());
    return raw ? (JSON.parse(raw) as BenchViewStore) : {};
  } catch {
    return {};
  }
}

// What this page shows of each bench. Each page of a browser, such as a second tab, has the
// same localStorage, and a choice there must not change the view here. So the page reads the
// stored entry of a bench once, and after that only the user of this page changes it. All
// hook instances of the page share it (BenchDetail + TerminalTabs both call this hook).
const pageEntries = new Map<string, BenchViewEntry>();

function readEntry(benchKey: string): BenchViewEntry {
  let entry = pageEntries.get(benchKey);
  if (entry === undefined) {
    entry = readStore()[benchKey] ?? {};
    pageEntries.set(benchKey, entry);
  }
  return entry;
}

/** Forgets what this page holds, as a reload does. */
export function _resetBenchViewStateForTest(): void {
  pageEntries.clear();
}

// Changes the entry of this page, and stores the patch for the next load. The patch goes on
// top of the stored entry, so the fields that another page stored there stay.
function writeEntry(benchKey: string, patch: Partial<BenchViewEntry>): void {
  pageEntries.set(benchKey, { ...readEntry(benchKey), ...patch });
  const store = readStore();
  const next: BenchViewEntry = { ...store[benchKey], ...patch };
  const updated = JSON.stringify({ ...store, [benchKey]: next });
  try {
    if (localStorage.getItem(storageKey()) !== updated) {
      localStorage.setItem(storageKey(), updated);
    }
  } catch {
    // Ignore storage failures (private mode, quota): the choice still holds for this
    // page, it just does not survive a reload.
  }
}

// Imperatively set a bench's active tab in storage without mounting the hook.
// Used when a bench is created and we want it to open on a specific tab before
// BenchDetail renders (e.g. a freshly created TestBench opening on the "testbench"
// tab, #467). Writing the entry is enough: BenchDetail reads it on mount.
export function setBenchActiveTab(projectId: string, benchId: number, tab: BenchTabId): void {
  writeEntry(`${projectId}:${benchId}`, { activeTab: tab });
}

export function useBenchViewState(projectId: string, benchId: number) {
  const benchKey = `${projectId}:${benchId}`;

  // Version counter is bumped after every write to trigger a re-render. Reading
  // the entry of the page each render (rather than caching in useState) means
  // the correct entry is returned immediately when benchKey changes across
  // react-router navigations that keep this hook instance alive.
  const [, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  const entry = readEntry(benchKey);

  const setActiveTab = useCallback(
    (tab: BenchTabId) => {
      writeEntry(benchKey, { activeTab: tab });
      bump();
    },
    [benchKey, bump],
  );

  const setActiveTerminalSessionId = useCallback(
    (id: string | null) => {
      writeEntry(benchKey, { activeTerminalSessionId: id ?? undefined });
      bump();
    },
    [benchKey, bump],
  );

  const setTestbenchCaseListCollapsed = useCallback(
    (collapsed: boolean) => {
      writeEntry(benchKey, { testbenchCaseListCollapsed: collapsed });
      bump();
    },
    [benchKey, bump],
  );

  const setTestbenchViewMode = useCallback(
    (mode: "cases" | "batches") => {
      writeEntry(benchKey, { testbenchViewMode: mode });
      bump();
    },
    [benchKey, bump],
  );

  const setHeaderCollapsed = useCallback(
    (collapsed: boolean) => {
      writeEntry(benchKey, { headerCollapsed: collapsed });
      bump();
    },
    [benchKey, bump],
  );

  const setDeliveryMapView = useCallback(
    (view: "graph" | "list") => {
      writeEntry(benchKey, { deliveryMapView: view });
      bump();
    },
    [benchKey, bump],
  );

  const setDeliveryGraphLayout = useCallback(
    (layout: BenchViewEntry["deliveryGraphLayout"]) => {
      writeEntry(benchKey, { deliveryGraphLayout: layout });
      bump();
    },
    [benchKey, bump],
  );

  return {
    activeTab: entry.activeTab,
    setActiveTab,
    activeTerminalSessionId: entry.activeTerminalSessionId,
    setActiveTerminalSessionId,
    testbenchCaseListCollapsed: entry.testbenchCaseListCollapsed ?? false,
    setTestbenchCaseListCollapsed,
    // Raw (possibly undefined): the panel needs to tell "no remembered view"
    // (first visit -> default Batches) apart from an explicit "cases".
    testbenchViewMode: entry.testbenchViewMode,
    setTestbenchViewMode,
    headerCollapsed: entry.headerCollapsed ?? false,
    setHeaderCollapsed,
    deliveryMapView: entry.deliveryMapView,
    setDeliveryMapView,
    deliveryGraphLayout: entry.deliveryGraphLayout,
    setDeliveryGraphLayout,
  };
}
