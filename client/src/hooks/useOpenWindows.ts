import { useEffect, useState } from "react";

/**
 * The keys of the open windows of the desktop app, kept up to date. It is undefined until
 * the desktop app has given them, and a browser has none.
 */
export function useOpenWindows(): RouboWindowKey[] | undefined {
  const [keys, setKeys] = useState<RouboWindowKey[] | undefined>(() =>
    window.roubo ? undefined : [],
  );
  useEffect(() => {
    if (!window.roubo) return;
    // The list can come after a change that it does not have, and then it is out of date.
    let isListNeeded = true;
    const show = (windows: { keys: RouboWindowKey[] }) => {
      if (isListNeeded) setKeys(windows.keys);
    };
    const stop = window.roubo.onWindowsChanged((windows) => {
      isListNeeded = false;
      setKeys(windows.keys);
    });
    window.roubo.listWindows().then(show, (err: unknown) => {
      console.warn("[roubo] open windows not read:", err);
      show({ keys: [] });
    });
    return () => {
      isListNeeded = false;
      stop();
    };
  }, []);
  return keys;
}
