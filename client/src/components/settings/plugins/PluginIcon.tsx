import { Plug, Puzzle } from "lucide-react";
import type { PluginSource } from "@roubo/shared";

// The icon of a plugin, from its manifest, or a fallback glyph. It says nothing
// that the name beside it does not say, so it is hidden from assistive
// technology. The plugin contract gives the two sizes: 32 on the card of a
// plugin, and 24 in the header of the Configure dialog.
export default function PluginIcon({
  plugin,
  size = 32,
}: {
  plugin: { source?: PluginSource; manifest?: { icon?: string } | null };
  size?: 24 | 32;
}) {
  const box = size === 24 ? "h-6 w-6" : "h-8 w-8";
  const icon = plugin.manifest?.icon;
  // Bundled plugins ship `data:` URIs; path-based icons aren't served by the
  // host today.
  const usable = typeof icon === "string" && icon.startsWith("data:");
  if (usable) {
    return (
      <img
        src={icon}
        alt=""
        data-testid="plugin-icon"
        className={`${box} shrink-0 rounded-md`}
        width={size}
        height={size}
      />
    );
  }
  const Fallback = plugin.source === "user" ? Puzzle : Plug;
  return (
    <div
      data-testid="plugin-icon-fallback"
      className={`flex ${box} shrink-0 items-center justify-center rounded-md bg-bg-hover text-text-body`}
    >
      <Fallback size={size / 2} aria-hidden />
    </div>
  );
}
