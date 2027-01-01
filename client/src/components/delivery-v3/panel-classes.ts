// The classes of a panel of the v3 Delivery tab, as the prototype has it in
// the rail of the `delivery` screen and in the views: a card on the surface
// with a header bar and a padded body. The rail, the decisions screen and
// the views stack such panels with a gap, and hold no card of their own.

export const RAIL_PANEL =
  "flex min-w-0 flex-col rounded-control border border-border bg-bg-surface";
export const RAIL_PANEL_HEADER =
  "flex min-w-0 flex-wrap items-baseline gap-x-2 border-b border-border px-3 py-2";
export const RAIL_PANEL_BODY = "flex min-w-0 flex-col gap-2 p-3";
/** The title of a panel of the rail. */
export const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";
/** DESIGN.md Count badge: accent-text on accent-muted. */
export const COUNT =
  "rounded-sm bg-accent-muted px-1.5 py-0.5 font-mono text-11 font-medium text-accent-text";
/** The column that stacks the panels: it scrolls inside and takes the focus. */
export const RAIL_COLUMN =
  "flex w-full shrink-0 flex-col gap-3 rounded-control lg:max-h-full lg:w-80 lg:overflow-y-auto";
