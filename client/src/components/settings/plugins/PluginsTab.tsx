import { useMemo, useState } from "react";
import { Button, DialogTrigger } from "react-aria-components";
import { Plus, Loader2 } from "lucide-react";
import type { PluginRecord } from "@roubo/shared";
import { usePlugins, useOpportunisticRecheckOnMount } from "../../../hooks/usePlugins";
import PluginCard from "./PluginCard";
import InstallPluginDialog from "./InstallPluginDialog";

const STRINGS = {
  heading: "Plugins",
  descriptionPrefix:
    "Plugins give Roubo its issue sources, component types and agents. Installed plugins live under ",
  descriptionSuffix: ".",
  pluginsDir: "~/.roubo/plugins/",
  installCta: "Install plugin",
  loadingPlugins: "Loading plugins...",
  loadFailedPrefix: "Failed to load plugins: ",
  listAriaLabel: "Installed plugins",
  noPlugins: "No plugins installed yet.",
  hintPrefix: "Click ",
  hintCta: "Install plugin",
  hintSuffix: " to add one from a Git URL or local directory.",
};

export default function PluginsTab() {
  const { data, isLoading, error } = usePlugins();
  const [installOpen, setInstallOpen] = useState(false);

  // IP-WU-050: opening the tab triggers a fresh connection-status re-check for
  // every enabled plugin. Disabled plugins are skipped per IP-FR-054.
  const enabledIds = useMemo(
    () => (data?.plugins ?? []).filter((p) => p.status === "enabled").map((p) => p.id),
    [data],
  );
  useOpportunisticRecheckOnMount(enabledIds);

  return (
    <div className="space-y-8">
      <header className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-14 font-semibold text-text-primary">{STRINGS.heading}</h3>
          <p className="mt-1 text-12 text-text-secondary leading-relaxed">
            {STRINGS.descriptionPrefix}
            <span className="font-mono">{STRINGS.pluginsDir}</span>
            {STRINGS.descriptionSuffix}
          </p>
        </div>
        <DialogTrigger isOpen={installOpen} onOpenChange={setInstallOpen}>
          <Button
            data-testid="install-plugin"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-12 font-medium rounded-control border border-border-strong bg-bg-surface text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <Plus size={14} />
            {STRINGS.installCta}
          </Button>
          <InstallPluginDialog />
        </DialogTrigger>
      </header>

      {isLoading && (
        <div className="flex items-center gap-2 text-12 text-text-secondary">
          <Loader2 size={14} className="animate-spin" />
          {STRINGS.loadingPlugins}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-danger-border bg-danger-surface px-3 py-2 text-13 text-danger-text"
        >
          {STRINGS.loadFailedPrefix}
          {(error as Error).message}
        </div>
      )}

      {data && <PluginList plugins={data.plugins} hostApiVersion={data.hostApiVersion} />}
    </div>
  );
}

function PluginList({
  plugins,
  hostApiVersion,
}: {
  plugins: PluginRecord[];
  hostApiVersion: string;
}) {
  return (
    <section aria-label={STRINGS.listAriaLabel}>
      {plugins.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border px-4 py-6 text-center">
          <p className="text-12 text-text-secondary">{STRINGS.noPlugins}</p>
          <p className="mt-1 text-11 text-text-secondary">
            {STRINGS.hintPrefix}
            <span className="font-medium">{STRINGS.hintCta}</span>
            {STRINGS.hintSuffix}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(360px,1fr))] gap-4">
          {plugins.map((p) => (
            // A bundled plugin and a user plugin can have the same id.
            <PluginCard key={`${p.source}:${p.id}`} plugin={p} hostApiVersion={hostApiVersion} />
          ))}
        </div>
      )}
    </section>
  );
}
