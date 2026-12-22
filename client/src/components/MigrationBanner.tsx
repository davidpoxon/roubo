import { Button } from "react-aria-components";
import { Link } from "react-router";
import { X } from "lucide-react";
import { useDismissMigrationBanner, useMigrationStatus } from "../hooks/useMigrationStatus";

// The one-time banner of the github.com migration (IP-FR-027). An earlier
// Roubo kept the GitHub token and the GitHub Project of each project itself.
// At its first start, this Roubo moves them to the github.com plugin, and this
// banner says so. It is a slim band at the top of the window, and it shows
// until the user dismisses it: the server keeps the dismissal, so it does not
// come back after a restart.
//
// When the migration failed and rolled back, the band is the danger variant
// and points to the Plugins page.

const LEARN_MORE_URL = "https://github.com/davidpoxon/roubo/blob/main/docs/integrations.md#github";

const STRINGS = {
  success: {
    label: "GitHub integration moved to a plugin",
    message:
      "Roubo now manages GitHub integration through a plugin. Your projects have been migrated; you don't need to take any action.",
    link: "Learn more",
  },
  rolledBack: {
    label: "GitHub configuration not migrated",
    message:
      "Roubo could not migrate your GitHub configuration automatically. Your existing setup is unchanged. Open the Plugins page for details.",
    link: "Open Plugins page",
  },
  dismiss: "Dismiss",
};

const LINK_CLASS =
  "shrink-0 font-medium underline underline-offset-2 outline-none rounded-sm focus-visible:ring-2 focus-visible:ring-focus-ring";

export default function MigrationBanner() {
  const { data } = useMigrationStatus();
  const dismiss = useDismissMigrationBanner();

  const banner = data?.banner;
  if (!banner) return null;

  const rolledBack = banner.status === "rolled-back";
  const strings = rolledBack ? STRINGS.rolledBack : STRINGS.success;

  return (
    <div
      role="status"
      aria-label={strings.label}
      data-testid="migration-banner"
      data-status={banner.status}
      className={`flex items-center gap-3 border-b px-4 py-1.5 text-13 ${
        rolledBack
          ? "border-danger-border bg-danger-surface text-danger-text"
          : "border-border bg-bg-surface text-text-body"
      }`}
    >
      <p className="min-w-0 flex-1 leading-relaxed">{strings.message}</p>
      {rolledBack ? (
        <Link to="/settings#plugins" data-testid="migration-banner-link" className={LINK_CLASS}>
          {strings.link}
        </Link>
      ) : (
        <a
          href={LEARN_MORE_URL}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="migration-banner-link"
          className={LINK_CLASS}
        >
          {strings.link}
        </a>
      )}
      <Button
        onPress={() => dismiss.mutate(banner.at)}
        isDisabled={dismiss.isPending}
        aria-label={STRINGS.dismiss}
        data-testid="migration-banner-dismiss"
        className="shrink-0 p-1 rounded-control hover:bg-bg-hover transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        <X size={16} aria-hidden="true" />
      </Button>
    </div>
  );
}
