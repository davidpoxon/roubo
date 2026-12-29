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
  const latestRef = useRef(tree ?? null);
  // Each read and each change has a number, so that an answer that comes after a later
  // change does not replace it.
  const turnRef = useRef(0);

  const show = useCallback((next: SplitTree | null) => {
    latestRef.current = next;
    setTree(next);
  }, []);

  useEffect(() => {
    const { roubo } = window;
    if (!roubo) return;
    const read = async () => {
      const turn = ++turnRef.current;
      let next = latestRef.current;
      try {
        next = readSplitTree((await roubo.layout.get())[benchKey]);
      } catch (err) {
        console.warn("[roubo] split layout not read:", err);
      }
      if (turn === turnRef.current) show(next);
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
  }, [benchKey, projectId, benchId, queryClient, show]);

  /** Change the tree and save it. `change` gets the tree of this moment. */
  const changeTree = useCallback(
    (change: (tree: SplitTree | null) => SplitTree | null) => {
      const next = change(latestRef.current);
      if (next === latestRef.current) return;
      turnRef.current += 1;
      show(next);
      void save(benchKey, next);
    },
    [benchKey, show],
  );

  return { tree, changeTree };
}
