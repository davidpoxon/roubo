import { Plug, Puzzle } from "lucide-react";
import type { PluginSource } from "@roubo/shared";

// The icon of a plugin, from its manifest, or a fallback glyph. It says nothing
// that the name beside it does not say, so it is hidden from assistive
// technology.
export default function PluginIcon({
  plugin,
}: {
  plugin: { source?: PluginSource; manifest?: { icon?: string } | null };
}) {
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
        className="h-8 w-8 shrink-0 rounded-md"
        width={32}
        height={32}
      />
    );
  }
  const Fallback = plugin.source === "user" ? Puzzle : Plug;
  return (
    <div
      data-testid="plugin-icon-fallback"
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-bg-hover text-text-body"
    >
      <Fallback size={16} aria-hidden />
    </div>
  );
}
