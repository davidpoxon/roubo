import { useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Radio, RadioGroup } from "react-aria-components";
import {
  ADJUSTMENT_FILTERS,
  EACH_KIND,
  inAdjustmentFilters,
  selectAdjustments,
  type AdjustmentEntry,
  type AdjustmentFilter,
} from "@roubo/shared/delivery-v3/selectors/adjustments";
import { controlAvailability } from "@roubo/shared/delivery-v3/selectors/controls";
import { lastControlOf, type V3ControlEntry } from "@roubo/shared/delivery-v3/selectors/lifecycle";
import { keyText } from "@roubo/shared/delivery-v3/selectors/owed";
import { localDayClockText } from "@roubo/shared/delivery-v3/selectors/run-time";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { useV3Control, useV3ControlEntries } from "../../hooks/useV3Control";
import Button from "../ui/Button";
import { focusRing } from "../ui/focus-ring";
import { FIELD_ERROR_CLASS } from "../ui/styles";
import AddBugForm, { type BugDraft } from "./AddBugForm";
import ControlState from "./ControlState";
import { RAIL_PANEL, SENT_BUTTON_CLASS } from "./panel-classes";

// The screen "Adjustments" of the v3 Delivery tab (DCB-WU-036). The link
// "Adjustments" of the header opens it in place of the strip, the board and
// the rail. Above the list, one filter selects the state (Open at first) with
// the count of each, and a second one selects the kind. The list scrolls in
// its own panel, one line for each adjustment, the newest first.
//
// A line holds the first line of the title. It is a button that opens its entry
// under it: the whole title and each other fact that the record has. The text
// goes into the page only then. Each text of the record shows as text, so
// markup in it makes no element.
//
// The operator has two controls here (DCB-WU-037), each only in a phase that
// permits it. The button "Add a bug" opens the form of a `fix.add` while the
// record has a verify gate (see AddBugForm.tsx). The opened entry of a finding
// that is a notice has the button "Promote", which sends one
// `finding.promote`, and the entry shows the state of the last one.
//
// An opened entry stays in the list when a new record takes it out of the
// filter, so it stays open and keeps the focus. When the operator then closes
// it, its line stays too, so the focus stays. A change of a filter closes and
// drops each entry that the new filters do not hold. With no open adjustment,
// the filter "Open" says so, also above a line that stays.

export default function AdjustmentsView({
  view,
  projectId,
  benchId,
  backLabel = "Back to the board",
  onBack,
  isShown = true,
}: {
  view: DeliveryV3View;
  projectId: string;
  benchId: number;
  backLabel?: string;
  onBack: () => void;
  // Whether the tab is on the page. The form is a dialog over the whole page.
  isShown?: boolean;
}) {
  const titleId = useId();
  // The time of the view, so a time of another day names its day.
  const { record, now } = view;
  // The send of the form of a bug. It lives here, so a failure stays when the
  // dialog closes.
  const bug = useV3Control(projectId, benchId);
  const controls = useV3ControlEntries(view, bug.sent);
  const lastBug = lastControlOf(controls, "fix.add");
  const bugPhase = controlAvailability(record.phase, "fix.add");
  const bugBlocked = !bugPhase.available
    ? bugPhase.reason
    : record.gates.length === 0
      ? "The delivery has no verify gate."
      : null;
  const canAddBug = bugBlocked === null;
  const canPromote = controlAvailability(record.phase, "finding.promote").available;
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState(() => emptyBug(record));
  // The number of the control that the draft of now was sent as, or null once
  // the operator changes the draft.
  const [sentAs, setSentAs] = useState<number | null>(null);
  const [filter, setFilter] = useState<AdjustmentFilter>("open");
  const [kind, setKind] = useState(EACH_KIND);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  // Each entry that the operator closed after it left the filters.
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const { entries, counts, kinds } = useMemo(() => selectAdjustments(record), [record]);
  const shown = entries.filter(
    (entry) =>
      inAdjustmentFilters(entry, filter, kind) || opened.has(entry.id) || kept.has(entry.id),
  );

  function select(nextFilter: AdjustmentFilter, nextKind: string) {
    setFilter(nextFilter);
    setKind(nextKind);
    const held = new Set(
      entries
        .filter((entry) => inAdjustmentFilters(entry, nextFilter, nextKind))
        .map((entry) => entry.id),
    );
    setOpened(new Set([...opened].filter((id) => held.has(id))));
    setKept(new Set([...kept].filter((id) => held.has(id))));
  }

  function toggle(entry: AdjustmentEntry) {
    const next = new Set(opened);
    if (!next.delete(entry.id)) next.add(entry.id);
    else if (!inAdjustmentFilters(entry, filter, kind)) setKept(new Set(kept).add(entry.id));
    setOpened(next);
  }

  // The form keeps what the operator wrote until the kernel applied it. An
  // empty form starts on a gate that the record has.
  function openForm() {
    const applied = controls.some(
      (control) => control.seq === sentAs && control.status === "applied",
    );
    const gateGone = !record.gates.some((gate) => gate.unit === draft.gate);
    if (applied || (gateGone && draft.ref + draft.title + draft.text === "")) {
      setDraft(emptyBug(record));
      setSentAs(null);
    }
    setAdding(true);
  }

  const noneOpen = filter === "open" && counts.open === 0;

  return (
    <section
      data-region="adjustments"
      aria-labelledby={titleId}
      className="flex min-h-0 w-full min-w-0 flex-1 flex-col gap-3"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button size="sm" onPress={onBack}>
          {backLabel}
        </Button>
        <h2 id={titleId} className="text-16 font-semibold text-text-primary">
          Adjustments
        </h2>
        {canAddBug && (
          <Button size="sm" className="ml-auto" onPress={openForm}>
            Add a bug
          </Button>
        )}
      </div>
      {isShown && adding && (
        <AddBugForm
          record={record}
          draft={draft}
          onChange={(patch) => {
            setDraft((current) => ({ ...current, ...patch }));
            setSentAs(null);
          }}
          onSend={(request) => void bug.send(request).then(setSentAs)}
          onClose={() => setAdding(false)}
          blocked={bugBlocked}
          sending={bug.sending}
          error={bug.error}
          last={lastBug}
        />
      )}
      <Segments
        label="State"
        value={filter}
        onChange={(next) => select(next as AdjustmentFilter, kind)}
        options={ADJUSTMENT_FILTERS.map(({ id, label }) => ({ id, label, count: counts[id] }))}
      />
      <Segments
        label="Kind"
        value={kind}
        onChange={(next) => select(filter, next)}
        options={[
          { id: EACH_KIND, label: "Each kind" },
          ...kinds.map((id) => ({ id, label: keyText(id) })),
        ]}
      />
      <div className={`${RAIL_PANEL} min-h-0 overflow-y-auto`}>
        {(noneOpen || shown.length === 0) && (
          <p className="p-3 text-13 text-text-secondary">
            {noneOpen ? "No adjustment is open" : "No adjustment matches the filters"}
          </p>
        )}
        {shown.length > 0 && (
          <ul aria-label="Adjustments" className="flex min-w-0 flex-col divide-y divide-border">
            {shown.map((entry) => (
              <Entry
                key={entry.id}
                entry={entry}
                now={now}
                isOpen={opened.has(entry.id)}
                onToggle={() => toggle(entry)}
                projectId={projectId}
                benchId={benchId}
                canPromote={canPromote && entry.kind === "finding" && entry.state === "notices"}
                promotion={promotionOf(controls, entry.id)}
              />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

// The last `finding.promote` that the bench sent for the adjustment, or null.
function promotionOf(controls: readonly V3ControlEntry[], id: string): V3ControlEntry | null {
  return (
    controls
      .filter((control) => control.kind === "finding.promote" && control.data.adjustment === id)
      .at(-1) ?? null
  );
}

// The empty form of a bug, on the first verify gate of the record.
function emptyBug(record: Pick<DeliveryV3View["record"], "gates">): BugDraft {
  return { gate: record.gates[0]?.unit ?? "", ref: "", title: "", text: "" };
}

// One group of segments, of which one is selected (DESIGN.md Mode switch).
function Segments({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: Array<{ id: string; label: string; count?: number }>;
  onChange: (next: string) => void;
}) {
  return (
    <RadioGroup
      aria-label={label}
      orientation="horizontal"
      value={value}
      onChange={onChange}
      className="flex flex-wrap items-center gap-1"
    >
      {options.map((option) => (
        <Radio
          key={option.id}
          value={option.id}
          className={({ isSelected, isFocusVisible }) =>
            [
              "cursor-pointer select-none rounded-sm border px-2.5 py-1 text-12",
              isSelected
                ? "border-accent-border bg-accent-muted text-accent-text"
                : "border-border text-text-body hover:bg-bg-hover",
              isFocusVisible ? "ring-2 ring-focus-ring" : "",
            ].join(" ")
          }
        >
          {option.label}
          {option.count !== undefined && (
            <>
              {" "}
              <span className="font-mono text-11">{option.count}</span>
            </>
          )}
        </Radio>
      ))}
    </RadioGroup>
  );
}

function Entry({
  entry,
  now,
  isOpen,
  onToggle,
  projectId,
  benchId,
  canPromote,
  promotion,
}: {
  entry: AdjustmentEntry;
  now: string;
  isOpen: boolean;
  onToggle: () => void;
  projectId: string;
  benchId: number;
  canPromote: boolean;
  promotion: V3ControlEntry | null;
}) {
  const detailId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  // The send of "Promote". The line stays while its entry closes and opens, so
  // one press writes one control, and a failure stays.
  const promote = useV3Control(projectId, benchId);
  return (
    <li data-testid="v3-adjustment" data-adjustment={entry.id} className="min-w-0">
      <button
        ref={toggleRef}
        type="button"
        aria-expanded={isOpen}
        aria-controls={isOpen ? detailId : undefined}
        onClick={onToggle}
        className={`flex w-full min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 py-2 text-left hover:bg-bg-hover ${focusRing} focus-visible:ring-inset`}
      >
        <span className="shrink-0 font-mono text-12 text-text-secondary">{entry.kindText}</span>{" "}
        <span className="shrink-0 rounded-sm bg-bg-hover px-1.5 py-px text-11 text-text-body">
          {entry.effectText}
        </span>{" "}
        <span className="shrink-0 text-12 text-text-secondary">{entry.authorText}</span>{" "}
        <time dateTime={entry.at} className="shrink-0 font-mono text-12 text-text-secondary">
          {localDayClockText(entry.at, now)}
        </time>{" "}
        {entry.title !== null && (
          <span
            className={`min-w-0 flex-1 basis-60 text-13 text-text-primary ${isOpen ? "whitespace-pre-wrap break-words" : "truncate"}`}
          >
            {isOpen ? entry.title : entry.titleLine}
          </span>
        )}
      </button>
      {isOpen && (
        <div id={detailId} className="bg-bg-base">
          <dl
            data-testid="v3-adjustment-facts"
            className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 px-3 py-2 text-13"
          >
            {entry.facts.map((fact) => (
              <div key={fact.label} className="contents">
                <dt className="text-12 text-text-secondary">{fact.label}</dt>
                <dd className="min-w-0 whitespace-pre-wrap break-words text-text-body">
                  {fact.value}
                </dd>
              </div>
            ))}
          </dl>
          {(canPromote || promotion !== null || promote.error !== null) && (
            <div className="flex min-w-0 flex-col items-start gap-1.5 px-3 pb-2">
              {canPromote && (
                <PromoteButton
                  pending={promote.sending || promotion?.status === "sent"}
                  onPress={() =>
                    void promote.send({
                      kind: "finding.promote",
                      target: null,
                      data: { adjustment: entry.id },
                    })
                  }
                  fallbackRef={toggleRef}
                />
              )}
              {promotion !== null && <ControlState entry={promotion} />}
              {promote.error !== null && (
                <p role="alert" className={FIELD_ERROR_CLASS}>
                  {promote.error}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </li>
  );
}

// The button "Promote" of a notice. While its control is sent, it is off: it
// sends nothing and keeps the focus. When a new record takes the button
// away while it has the focus, the focus goes to the line of its entry.
function PromoteButton({
  pending,
  onPress,
  fallbackRef,
}: {
  pending: boolean;
  onPress: () => void;
  fallbackRef: RefObject<HTMLButtonElement | null>;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = ref.current;
    const fallback = fallbackRef.current;
    return () => {
      if (button !== null && document.activeElement === button) fallback?.focus();
    };
  }, [fallbackRef]);
  return (
    <Button
      ref={ref}
      size="sm"
      aria-disabled={pending || undefined}
      className={SENT_BUTTON_CLASS}
      onPress={() => {
        if (!pending) onPress();
      }}
    >
      Promote
    </Button>
  );
}
