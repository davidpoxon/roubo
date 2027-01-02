import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import {
  _resetBenchViewStateForTest,
  setBenchActiveTab,
  useBenchViewState,
} from "./useBenchViewState";

const STORAGE_KEY = "roubo-bench-view-state";

/** The page forgets what it holds, and reads the storage again. */
const reloadPage = _resetBenchViewStateForTest;

beforeEach(() => {
  localStorage.clear();
});

describe("useBenchViewState", () => {
  it("returns undefined values when storage is empty", () => {
    const { result } = renderHook(() => useBenchViewState("proj", 1));
    expect(result.current.activeTab).toBeUndefined();
    expect(result.current.activeTerminalSessionId).toBeUndefined();
  });

  it("setBenchActiveTab writes the active tab into storage without mounting the hook", () => {
    setBenchActiveTab("proj", 7, "testbench");
    const store = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    expect(store["proj:7"].activeTab).toBe("testbench");
  });

  it("setBenchActiveTab preserves other persisted fields for the bench", () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ "proj:7": { activeTerminalSessionId: "sess-1" } }),
    );
    setBenchActiveTab("proj", 7, "testbench");
    const store = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    expect(store["proj:7"]).toEqual({
      activeTerminalSessionId: "sess-1",
      activeTab: "testbench",
    });
  });

  it("setActiveTab writes to localStorage and updates state", () => {
    const { result } = renderHook(() => useBenchViewState("proj", 1));

    act(() => {
      result.current.setActiveTab("info");
    });

    expect(result.current.activeTab).toBe("info");
    const store = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    expect(store["proj:1"].activeTab).toBe("info");
  });

  it("reads the persisted activeTab from localStorage after a reload", () => {
    const { result: a } = renderHook(() => useBenchViewState("proj", 1));
    act(() => {
      a.current.setActiveTab("terminal");
    });

    reloadPage();
    const { result: b } = renderHook(() => useBenchViewState("proj", 1));
    expect(b.current.activeTab).toBe("terminal");
  });

  it("setActiveTerminalSessionId writes the session id to localStorage", () => {
    const { result } = renderHook(() => useBenchViewState("proj", 1));

    act(() => {
      result.current.setActiveTerminalSessionId("session-xyz");
    });

    expect(result.current.activeTerminalSessionId).toBe("session-xyz");
    const store = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    expect(store["proj:1"].activeTerminalSessionId).toBe("session-xyz");
  });

  it("setActiveTerminalSessionId(null) clears the field without removing the entry", () => {
    const { result } = renderHook(() => useBenchViewState("proj", 1));
    act(() => {
      result.current.setActiveTab("terminal");
    });
    act(() => {
      result.current.setActiveTerminalSessionId("session-xyz");
    });

    act(() => {
      result.current.setActiveTerminalSessionId(null);
    });

    expect(result.current.activeTerminalSessionId).toBeUndefined();
    const store = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    // Entry for the bench still exists (activeTab preserved)
    expect(store["proj:1"].activeTab).toBe("terminal");
    expect(store["proj:1"].activeTerminalSessionId).toBeUndefined();
  });

  it("state for two different benches does not cross-contaminate", () => {
    const { result: bench1 } = renderHook(() => useBenchViewState("proj", 1));
    const { result: bench2 } = renderHook(() => useBenchViewState("proj", 2));

    act(() => {
      bench1.current.setActiveTab("components");
    });
    act(() => {
      bench2.current.setActiveTab("info");
    });

    expect(bench1.current.activeTab).toBe("components");
    expect(bench2.current.activeTab).toBe("info");
    const store = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    expect(store["proj:1"].activeTab).toBe("components");
    expect(store["proj:2"].activeTab).toBe("info");
  });

  it("corrupted JSON in localStorage is handled gracefully", () => {
    localStorage.setItem(STORAGE_KEY, "not-valid-json{{{");

    const { result } = renderHook(() => useBenchViewState("proj", 1));

    expect(result.current.activeTab).toBeUndefined();
    expect(result.current.activeTerminalSessionId).toBeUndefined();
  });

  it("two concurrent instances do not clobber each other's fields", () => {
    // BenchDetail and TerminalTabs both call this hook independently.
    // Each must write only its own field without overwriting the other's.
    const { result: detailHook } = renderHook(() => useBenchViewState("proj", 1));
    act(() => {
      detailHook.current.setActiveTab("terminal");
    });

    const { result: terminalHook } = renderHook(() => useBenchViewState("proj", 1));
    act(() => {
      terminalHook.current.setActiveTerminalSessionId("session-1");
    });

    // Both fields must survive in localStorage
    reloadPage();
    const { result: reader } = renderHook(() => useBenchViewState("proj", 1));
    expect(reader.current.activeTab).toBe("terminal");
    expect(reader.current.activeTerminalSessionId).toBe("session-1");
  });

  it("re-reads the entry for the new benchKey when the hook is re-rendered with different args", () => {
    const { result, rerender } = renderHook(
      ({ projectId, benchId }: { projectId: string; benchId: number }) =>
        useBenchViewState(projectId, benchId),
      { initialProps: { projectId: "proj", benchId: 1 } },
    );

    act(() => {
      result.current.setActiveTab("terminal");
    });
    expect(result.current.activeTab).toBe("terminal");

    // Same hook instance, new benchKey: simulates react-router navigating
    // from /benches/1 to /benches/2 while BenchDetail stays mounted.
    rerender({ projectId: "proj", benchId: 2 });
    expect(result.current.activeTab).toBeUndefined();

    act(() => {
      result.current.setActiveTab("info");
    });
    expect(result.current.activeTab).toBe("info");

    // Navigating back restores bench 1's persisted tab.
    rerender({ projectId: "proj", benchId: 1 });
    expect(result.current.activeTab).toBe("terminal");
  });

  it("shows a choice at once, also when the browser refuses to store it", () => {
    const { result } = renderHook(() => useBenchViewState("proj", 1));
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("the quota is used up", "QuotaExceededError");
    });
    act(() => result.current.setActiveTab("info"));
    expect(result.current.activeTab).toBe("info");
  });

  it("state for different projects does not cross-contaminate", () => {
    const { result: projA } = renderHook(() => useBenchViewState("proj-a", 1));
    const { result: projB } = renderHook(() => useBenchViewState("proj-b", 1));

    act(() => {
      projA.current.setActiveTab("terminal");
    });
    act(() => {
      projB.current.setActiveTab("info");
    });

    expect(projA.current.activeTab).toBe("terminal");
    expect(projB.current.activeTab).toBe("info");
  });
});

describe("useBenchViewState in two pages of one browser", () => {
  /** What another page of the browser does when the user chooses there. */
  function writeInOtherPage(views: object) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(views));
  }
  const openBench = (benchId: number) =>
    renderHook(({ id }: { id: number }) => useBenchViewState("proj", id), {
      initialProps: { id: benchId },
    });

  it("keeps the view of this page when another page changes it", () => {
    writeInOtherPage({ "proj:1": { activeTab: "testbench", headerCollapsed: true } });
    const { result, rerender } = openBench(1);

    writeInOtherPage({ "proj:1": { activeTab: "terminal", headerCollapsed: false } });
    rerender({ id: 1 });
    expect(result.current).toMatchObject({ activeTab: "testbench", headerCollapsed: true });

    // A choice here changes only what the user chose.
    act(() => result.current.setHeaderCollapsed(false));
    expect(result.current).toMatchObject({ activeTab: "testbench", headerCollapsed: false });
  });

  it("keeps the view of a bench with nothing stored when another page stores one", () => {
    const { result, rerender } = openBench(1);
    writeInOtherPage({ "proj:1": { activeTab: "terminal" } });
    rerender({ id: 1 });
    expect(result.current.activeTab).toBeUndefined();
  });

  it("keeps the view of each bench while the user is on another bench", () => {
    writeInOtherPage({ "proj:1": { activeTab: "testbench" }, "proj:2": { activeTab: "info" } });
    const { result, rerender, unmount } = openBench(1);
    rerender({ id: 2 });
    expect(result.current.activeTab).toBe("info");

    writeInOtherPage({ "proj:1": { activeTab: "terminal" }, "proj:2": { activeTab: "terminal" } });
    rerender({ id: 1 });
    expect(result.current.activeTab).toBe("testbench");

    // Also when the page showed no bench in between.
    unmount();
    expect(openBench(2).result.current.activeTab).toBe("info");
  });

  it("stores a choice beside those of the other page, and a reload restores them", () => {
    const { result } = openBench(1);
    writeInOtherPage({ "proj:1": { activeTab: "terminal" }, "proj:2": { activeTab: "info" } });
    act(() => result.current.setHeaderCollapsed(true));

    reloadPage();
    expect(openBench(1).result.current).toMatchObject({
      activeTab: "terminal",
      headerCollapsed: true,
    });
    expect(openBench(2).result.current.activeTab).toBe("info");
  });
});

describe("useBenchViewState in the windows of the desktop app", () => {
  afterEach(() => void vi.unstubAllGlobals());

  /** The page of the window of `key`, which has just loaded. */
  function openPage(key: RouboWindowKey) {
    vi.stubGlobal("roubo", { windowKey: key });
    reloadPage();
    return renderHook(() => useBenchViewState("proj", 1)).result;
  }

  it("MBI-TC-005 keeps the tab and the session of each window apart, also after a reload", () => {
    const main = openPage("main");
    act(() => main.current.setActiveTab("components"));
    act(() => main.current.setActiveTerminalSessionId("session-1"));

    const popped = openPage("bench:proj:1");
    expect(popped.current.activeTab).toBeUndefined();
    expect(popped.current.activeTerminalSessionId).toBeUndefined();
    act(() => popped.current.setActiveTab("terminal"));
    act(() => popped.current.setActiveTerminalSessionId("session-2"));

    const views = (["main", "bench:proj:1"] as const).map((key) => openPage(key).current);
    expect(views).toMatchObject([
      { activeTab: "components", activeTerminalSessionId: "session-1" },
      { activeTab: "terminal", activeTerminalSessionId: "session-2" },
    ]);
  });
});

describe("useBenchViewState headerCollapsed (#809)", () => {
  it("defaults headerCollapsed to false", () => {
    const { result } = renderHook(() => useBenchViewState("proj-1", 1));
    expect(result.current.headerCollapsed).toBe(false);
  });

  it("persists headerCollapsed to localStorage under the per-bench key", () => {
    const { result } = renderHook(() => useBenchViewState("proj-1", 1));
    act(() => result.current.setHeaderCollapsed(true));
    expect(result.current.headerCollapsed).toBe(true);
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    expect(stored["proj-1:1"].headerCollapsed).toBe(true);
  });

  it("reads back a previously persisted collapsed state", () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ "proj-1:2": { headerCollapsed: true } }));
    const { result } = renderHook(() => useBenchViewState("proj-1", 2));
    expect(result.current.headerCollapsed).toBe(true);
  });

  it("keeps headerCollapsed isolated per bench", () => {
    const { result } = renderHook(() => useBenchViewState("proj-1", 1));
    act(() => result.current.setHeaderCollapsed(true));
    const other = renderHook(() => useBenchViewState("proj-1", 9));
    expect(other.result.current.headerCollapsed).toBe(false);
  });

  it("does not clobber other persisted fields when toggling", () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ "proj-1:1": { activeTab: "info" } }));
    const { result } = renderHook(() => useBenchViewState("proj-1", 1));
    act(() => result.current.setHeaderCollapsed(true));
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    expect(stored["proj-1:1"]).toEqual({ activeTab: "info", headerCollapsed: true });
  });
});

describe("useBenchViewState testbenchViewMode (#842)", () => {
  it("leaves testbenchViewMode undefined until a view is picked (first-visit signal)", () => {
    const { result } = renderHook(() => useBenchViewState("proj-1", 1));
    expect(result.current.testbenchViewMode).toBeUndefined();
  });

  it("persists testbenchViewMode to localStorage under the per-bench key", () => {
    const { result } = renderHook(() => useBenchViewState("proj-1", 1));
    act(() => result.current.setTestbenchViewMode("cases"));
    expect(result.current.testbenchViewMode).toBe("cases");
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    expect(stored["proj-1:1"].testbenchViewMode).toBe("cases");
  });

  it("reads back a previously persisted view", () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ "proj-1:2": { testbenchViewMode: "batches" } }),
    );
    const { result } = renderHook(() => useBenchViewState("proj-1", 2));
    expect(result.current.testbenchViewMode).toBe("batches");
  });

  it("keeps testbenchViewMode isolated per bench", () => {
    const { result } = renderHook(() => useBenchViewState("proj-1", 1));
    act(() => result.current.setTestbenchViewMode("cases"));
    const other = renderHook(() => useBenchViewState("proj-1", 9));
    expect(other.result.current.testbenchViewMode).toBeUndefined();
  });

  it("does not clobber other persisted fields when setting the view", () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ "proj-1:1": { activeTab: "info" } }));
    const { result } = renderHook(() => useBenchViewState("proj-1", 1));
    act(() => result.current.setTestbenchViewMode("batches"));
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    expect(stored["proj-1:1"]).toEqual({ activeTab: "info", testbenchViewMode: "batches" });
  });
});
