import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { paneSessions, type SplitNode, type SplitTree } from "../lib/split-layout";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function isSplitNode(value: unknown): value is SplitNode {
  if (!isRecord(value)) return false;
  if (value.type === "pane") return typeof value.sessionId === "string";
  const { type, dir, sizes, children } = value;
  if (type !== "split" || (dir !== "row" && dir !== "column")) return false;
  if (!Array.isArray(sizes) || !Array.isArray(children)) return false;
  return (
    children.length > 1 &&
    children.length === sizes.length &&
    sizes.every((size) => typeof size === "number" && size > 0) &&
    // The shares are the result of divisions, so their sum is not always exactly 1.
    Math.abs(sizes.reduce((sum, size) => sum + size, 0) - 1) < 0.001 &&
    children.every(isSplitNode)
  );
}

/** The saved split tree, or null when it has another version or another form. */
export function readSplitTree(saved: unknown): SplitTree | null {
  if (!isRecord(saved) || saved.version !== 1 || !isSplitNode(saved.root)) return null;
  const panes = paneSessions(saved.root);
  // A session has one terminal on the page, so it has one pane.
  if (new Set(panes).size !== panes.length) return null;
  return { version: 1, root: saved.root };
}

const storageKey = (benchKey: string) => `roubo-split-layout:${benchKey}`;

type TreeChange = (tree: SplitTree | null) => SplitTree | null;

function readStorage(benchKey: string): SplitTree | null {
  try {
    return readSplitTree(JSON.parse(localStorage.getItem(storageKey(benchKey)) ?? "null"));
  } catch {
    return null;
  }
}

async function save(benchKey: string, tree: SplitTree | null): Promise<void> {
  try {
    if (window.roubo) await window.roubo.layout.setSplit(benchKey, tree);
    else if (tree) localStorage.setItem(storageKey(benchKey), JSON.stringify(tree));
    else localStorage.removeItem(storageKey(benchKey));
  } catch (err) {
    console.warn("[roubo] split layout not saved:", err);
  }
}

/** The hook that is on the page for each bench, by the function that changes its tree. */
const hooksOnPage = new Map<string, (change: TreeChange) => void>();
let savedChanges = Promise.resolve();

/**
 * Change the tree of a bench whose view the user left, such as for a session that the server
 * created after that. When the bench is on the page again, its hook makes the change.
 */
function changeSavedTree(benchKey: string, change: TreeChange): void {
  // One after the other, so that no change starts from a tree that lacks the one before it.
  savedChanges = savedChanges.then(async () => {
    try {
      const tree = window.roubo
        ? readSplitTree((await window.roubo.layout.get())[benchKey])
        : readStorage(benchKey);
      const changeOnPage = hooksOnPage.get(benchKey);
      if (changeOnPage) {
        changeOnPage(change);
        return;
      }
      const next = change(tree);
      if (next !== tree) await save(benchKey, next);
    } catch (err) {
      console.warn("[roubo] split layout not changed:", err);
    }
  });
}

/**
 * The saved split tree of a bench. The desktop app holds one tree for each bench, which all
 * its windows share. A plain browser keeps the tree in `localStorage`.
 *
 * `tree` is null with no split, and undefined until the desktop app has given the tree.
 * A component that uses this hook needs a new `key` for another bench.
 */
export function useLayoutHydrator(projectId: string, benchId: number) {
  const benchKey = `${projectId}:${benchId}`;
  const queryClient = useQueryClient();
  const [tree, setTree] = useState<SplitTree | null | undefined>(() =>
    window.roubo ? undefined : readStorage(benchKey),
  );
  const latestRef = useRef(tree);
  const mountedRef = useRef(false);
  // The changes that came before the desktop app gave the tree.
  const waitingRef = useRef<TreeChange[]>([]);
  // Each read and each change has a number, so that an answer that comes after a later
  // change does not replace it.
  const turnRef = useRef(0);

  const show = useCallback((next: SplitTree | null) => {
    latestRef.current = next;
    setTree(next);
  }, []);

  const changeOnPage = useCallback(
    (change: TreeChange) => {
      if (latestRef.current === undefined) {
        waitingRef.current.push(change);
        return;
      }
      const next = change(latestRef.current);
      if (next === latestRef.current) return;
      turnRef.current += 1;
      show(next);
      void save(benchKey, next);
    },
    [benchKey, show],
  );

  useEffect(() => {
    const waiting = waitingRef.current;
    mountedRef.current = true;
    hooksOnPage.set(benchKey, changeOnPage);
    return () => {
      mountedRef.current = false;
      if (hooksOnPage.get(benchKey) === changeOnPage) hooksOnPage.delete(benchKey);
      for (const change of waiting.splice(0)) changeSavedTree(benchKey, change);
    };
  }, [benchKey, changeOnPage]);

  useEffect(() => {
    const { roubo } = window;
    if (!roubo) return;
    const read = async () => {
      const turn = ++turnRef.current;
      let next = latestRef.current ?? null;
      try {
        next = readSplitTree((await roubo.layout.get())[benchKey]);
      } catch (err) {
        console.warn("[roubo] split layout not read:", err);
      }
      if (turn !== turnRef.current) return;
      show(next);
      waitingRef.current.splice(0).forEach(changeOnPage);
    };
    const stop = roubo.onLayoutChanged((change) => {
      if (change.benchKey !== benchKey) return;
      void read();
      // The other window can have opened a session for its new pane.
      void queryClient.invalidateQueries({ queryKey: ["terminals", projectId, benchId] });
    });
    void read();
    return () => {
      turnRef.current += 1;
      stop();
    };
  }, [benchKey, projectId, benchId, queryClient, show, changeOnPage]);

  /**
   * Change the tree and save it. `change` gets the tree of this moment. It also works after
   * the user left the bench.
   */
  const changeTree = useCallback(
    (change: TreeChange) => {
      if (mountedRef.current) changeOnPage(change);
      else changeSavedTree(benchKey, change);
    },
    [benchKey, changeOnPage],
  );

  return { tree, changeTree };
}
