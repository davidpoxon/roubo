import { useLocation } from "react-router";

/** Gives the path of the page to `onChange` at each render. */
export function LocationCapture({ onChange }: { onChange: (path: string) => void }) {
  const location = useLocation();
  onChange(location.pathname);
  return null;
}
