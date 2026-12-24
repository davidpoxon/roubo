// The listeners that the app shell mounts above its pages.

import { useDeepLink } from "../hooks/useDeepLink";
import { useNotificationStream } from "../hooks/useNotificationStream";

export function StreamListener() {
  useNotificationStream();
  return null;
}

export function DesktopListeners() {
  useNotificationStream();
  useDeepLink();
  return null;
}
