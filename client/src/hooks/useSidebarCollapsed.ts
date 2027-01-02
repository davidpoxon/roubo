import { useState, useCallback } from "react";

const STORAGE_KEY = "roubo-sidebar-collapsed";

function read(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function write(collapsed: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, collapsed ? "true" : "false");
  } catch {
    // Ignore storage failures (private mode, quota): the toggle still works
    // for the session, it just does not persist.
  }
}

// App-global projects-sidebar collapse (#525). The sidebar is not scoped to a
// bench, so its collapse preference lives in its own top-level key rather than
// the per-bench view-state store. The page reads it once, when the sidebar mounts:
// the pages of one browser share localStorage, and a toggle in another one must
// not change this page.
export function useSidebarCollapsed() {
  const [collapsed, setShown] = useState(read);

  const setCollapsed = useCallback((next: boolean) => {
    write(next);
    setShown(next);
  }, []);

  return { collapsed, setCollapsed };
}
