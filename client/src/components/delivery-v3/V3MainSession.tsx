import { ageText, type DeliveryV3View } from "@roubo/shared/delivery-v3/view";

// The line "Main session" of the v3 Delivery tab (DCB-FR-007). This unit
// gives the region its place and the last sign of life of the host from
// `host.run_seen_at`; the unit of the main session fills the rest of it.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

export default function V3MainSession({ view }: { view: DeliveryV3View }) {
  const { host } = view.record;
  return (
    <section
      data-region="main-session"
      aria-label="Main session"
      className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 rounded-control border border-border bg-bg-surface px-3 py-2 text-12"
    >
      <h3 className={EYEBROW}>Main session</h3>
      {host.permission_mode !== null && (
        <span className="font-mono text-text-secondary">{host.permission_mode}</span>
      )}
      <span
        data-testid="v3-main-session-seen"
        data-seen-at={host.run_seen_at}
        className="ml-auto text-text-secondary"
      >
        alive {ageText(host.run_seen_at, view.now)}
      </span>
    </section>
  );
}
