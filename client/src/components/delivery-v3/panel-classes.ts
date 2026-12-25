// The classes of a panel of the v3 Delivery tab, as the prototype has it in
// the rail of the `delivery` screen and in the views: a card on the surface
// with a header bar and a padded body. The rail, the column of the talk and
// the views stack such panels with a gap, and hold no card of their own.

export const RAIL_PANEL =
  "flex min-w-0 flex-col rounded-control border border-border bg-bg-surface";
export const RAIL_PANEL_HEADER =
  "flex min-w-0 flex-wrap items-baseline gap-x-2 border-b border-border px-3 py-2";
export const RAIL_PANEL_BODY = "flex min-w-0 flex-col gap-2 p-3";
/** The column that stacks the panels: it scrolls inside and takes the focus. */
export const RAIL_COLUMN =
  "flex w-full shrink-0 flex-col gap-3 rounded-control lg:max-h-full lg:w-80 lg:overflow-y-auto";

// A button whose control is sent and not yet handled. It says so with
// `aria-disabled`, so it keeps the focus, and it takes the disabled look of
// DESIGN.md, with no ground for a hover or a press. React Aria's `isPending` is
// not used: its announcement leaves an element with no name behind when the
// button leaves the page.
export const SENT_BUTTON_CLASS = "aria-disabled:opacity-40 aria-disabled:pointer-events-none";
