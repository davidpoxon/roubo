import { useEffect, useRef, useState } from "react";
import type { DeliveryAgentParams } from "@roubo/shared";
import { showsAgentPlaces } from "@roubo/shared/delivery-v3/selectors/agent-places";
import { takesAdjustments } from "@roubo/shared/delivery-v3/selectors/controls";
import { silenceText } from "@roubo/shared/delivery-v3/selectors/host";
import {
  RESUME_REQUEST,
  shortId,
  steerScreenOffers,
} from "@roubo/shared/delivery-v3/selectors/lifecycle";
import { selectProposal } from "@roubo/shared/delivery-v3/selectors/proposal";
import { showsSummary } from "@roubo/shared/delivery-v3/selectors/summary";
import { selectUnitFacts } from "@roubo/shared/delivery-v3/selectors/unit";
import type { DeliveryV3Activity } from "@roubo/shared/delivery-v3/activity";
import type { DeliveryV3Plan } from "@roubo/shared/delivery-v3/contract";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { useDialogControl } from "../../hooks/useDialogControl";
import { useFocusKeeper } from "../../hooks/useFocusKeeper";
import { useHostRelaunch } from "../../hooks/useHostRelaunch";
import { useV3Activity } from "../../hooks/useV3Activity";
import { V3SentControlsProvider } from "../../hooks/useV3Control";
import * as api from "../../lib/api";
import { agentOpener } from "./agent-opener";
import AdjustmentsView from "./AdjustmentsView";
import AgentPlaces from "./AgentPlaces";
import DependencyMap from "./DependencyMap";
import LedgerChange from "./LedgerChange";
import MergeOnForge from "./MergeOnForge";
import NeedsYouStrip from "./NeedsYouStrip";
import PlanConfirmation from "./PlanConfirmation";
import ProposedPlan from "./ProposedPlan";
import RelaunchDialog from "./RelaunchDialog";
import SessionLine from "./SessionLine";
import StackBoard from "./StackBoard";
import SteerView from "./SteerView";
import UnitView from "./UnitView";
import V3DecisionsView from "./V3DecisionsView";
import V3Digest from "./V3Digest";
import V3Header from "./V3Header";
import V3Rail from "./V3Rail";
import V3Summary from "./V3Summary";

// The Delivery tab of a delivery of contract 3 (DCB-FR-007, DCB-WU-002). Its
// regions keep the order of the `delivery` screen: the header, the line "Main
// session", the strip of what needs the operator and the panel "Agents" (#2197)
// across the tab, then the stack board with the rail beside it (under it on a narrow tab). Each region
// has its own component, so a later unit changes only its own region. Each
// fact comes from the view, which comes from the record file.
//
// A layer of the board opens the `unit` screen in the same tab: the header and
// the line "Main session" stay, and the timeline of the unit with its facts
// take the place of the strip, the agents, the board and the rail, as each other
// screen does. The link "Cases,
// time and digest" of the header opens the `digest` screen the same way
// (DCB-WU-003): the digest, the cases and the time of each unit take their
// place. The tab fills the height of its panel, so the board, the timeline and
// the digest scroll inside their own panels. The strip, the agents and the
// board scroll as one when they leave too little height for the board.
//
// The decision item of the strip takes each answer itself, one decision at a time
// (#2196). Each entry of "Decided for you" in the rail opens the
// `decisions` screen on the card of that decision (DCB-WU-010): the cards take
// the place of the strip, the board and the rail. The tab keeps each control
// that a card sent (V3SentControlsProvider), so a refusal of the kernel still
// shows after the screen changes and the card mounts again. The list is
// keyed by the delivery: a new delivery on the bench starts with none.
//
// A layer that can merge opens the merge view in the same way (DCB-WU-029, the
// `merge-ready` screen): its forge facts, the wait for the merge, the note to
// merge one layer at a time and the button "Merge on GitHub" take the place
// of the strip, the board and the rail. The view stays open when the record
// changes, so a layer that can no longer merge shows its facts with no
// button. Its button "Timeline of the unit" opens the unit view.
//
// The link "Dependencies" of the header opens the dependency map (DCB-WU-020,
// the `map` screen) the same way: the map takes the place of the strip, the
// board and the rail, or of the plan before its confirmation.
//
// A link of the header stays while its screen is open, so it keeps the focus.
// Each other control that opens a screen leaves the tab, so the focus goes into
// the screen: to the title of the unit, or to the card of the decision (see
// focusScreen).
//
// Once a screen closes, the focus goes back to the control of the tab that
// opened it: the link of the header, or the button of the layer, of the agent or
// of the decision (see focusOpener). A screen that opens another one keeps the first
// control, so the unit view of the digest gives the focus to the digest link.
//
// A control can also leave with a new record, such as "Pause" once the kernel
// applied it. Its focus then goes to the nearest part around it that is still on
// the tab, or to the tab (see useFocusKeeper). A place that knows a better
// target gives the focus to it first.
//
// The link "Adjustments" of the header opens the adjustments (DCB-WU-036) the
// same way as the map, also before the confirmation of the plan. A record of
// contract 3.0.0 has no adjustments, so its header has no such link.
//
// `initialView` opens the tab on the `unit`, the `merge`, the `digest`, the
// `decisions`, the `steer` or the `map` screen, as the fixture of that screen
// asks (DCB-WU-028). `countOn` false
// keeps the clock of the line "Main session" and the strip at the `now` of
// the view, as a screen fixture needs (see useViewClock).
//
// A record in the phase `awaiting_confirmation` shows the plan confirmation
// (DCB-WU-009) in place of the strip, the board and the rail: the plan fills
// the tab, with the confirmation beside it. The record that the kernel writes
// once it applies the confirmation is in another phase, so the tab shows the
// board again.
//
// The controls of the delivery (DCB-WU-012): the link "Steer and control" of
// the header opens the `steer` screen the same way as the digest, with the
// steering, the settings, the mode, the pause, the resume and the wind-down,
// each as the phase permits it. The header has the link only while the screen
// has something for the phase. The strip offers the resume of a paused or a
// wound-down delivery too. In the phase `awaiting_approval` the summary of the
// delivery takes the place of the board, the rail holds the cost and
// the time, and the item of the final approval in the strip gives the
// approval. In the phase `complete` the summary stays, and the strip
// goes: nothing needs the operator, and the bench offers no control.
//
// What each agent does right now (DCB-FR-085) comes from the activity that the
// kernel writes beside the record, and not from the record. The tab reads it
// every 2 seconds and gives it to the agents and to the board, so both cards of
// a unit say the same.
//
// The host session (DCB-WU-011): the line "Main session" and the item of a
// stopped host in the strip offer the relaunch (see selectors/host.ts). The
// relaunch opens a dialog over the tab when the session of the bench is still
// live, or when the agent plugin no longer declares the kept model (see
// useHostRelaunch). The strip shows the error of a relaunch; the line shows
// it while the strip is not on the tab.
//
// The changed ledger (DCB-WU-030): the item of the strip for `ledger.pending`
// opens the change view, a dialog over the tab, with the accept of the change
// (see LedgerChange). Once the kernel applies the accept, the record has no
// change and the dialog closes. The dialog stays with the change it opened
// on: a record that holds another change closes it, and the operator opens
// the new change from the strip.
//
// The proposed plan (DCB-WU-039): the item of the strip for a plan that a
// change of the spec proposes during the run opens a dialog over the tab, with
// its confirmation (see ProposedPlan). The dialog closes once the record has
// no open proposal. When another plan takes the place of the one that it
// shows, the dialog stays and shows the new text.
//
// The tab holds the request of each of these two dialogs and its error (see
// useDialogControl), because a dialog can close before the answer comes
// (DCB-WU-050). While the dialog is closed, its item of the strip shows the
// error. The error goes with the next send, and once the record has no change
// or no proposal.
//
// The tab stays mounted while the operator is on another tab of the bench
// (`isShown` false), so it keeps the screen, the controls that it sent and their
// errors (#2110). Meanwhile its clocks stop. A dialog is over the whole page and
// not in the tab, so it shows only while the tab does. The `digest` screen
// leaves the page too, so the return reads the digest and the cases again.

/** A screen of the tab that takes the place of the board. */
export type V3TabView =
  | { name: "unit"; unit: string }
  | { name: "merge"; unit: string }
  | { name: "digest" }
  | { name: "adjustments" }
  | { name: "decisions"; decision: string | null }
  | { name: "steer" }
  // The unit that the map opens on, or null.
  | { name: "map"; unit: string | null };

// The control of the board, the agents or the rail that opens a screen, as its
// `data-opens` names it. That control leaves the tab while the screen is open,
// so the tab finds the new one by this name.
function openerOf(view: V3TabView | null): string | null {
  if (view?.name === "unit" || view?.name === "merge") return `layer:${view.unit}`;
  if (view?.name === "decisions") return `rail:${view.decision ?? "all"}`;
  return null;
}

// Gives the focus to the control that opened the closed screen: the link of the
// header, or the control that `opener` names. That control can be gone, such as
// after a merge or an answer. Then the focus goes to the board for a layer or an
// agent, and first to the layer of the unit of that agent. Else it goes to the rail, or to the first link of the header while the tab shows the plan.
function focusOpener(tab: HTMLElement, opener: HTMLElement | string | null): void {
  const find = (selector: string) => tab.querySelector<HTMLElement>(selector);
  let target: HTMLElement | null | undefined;
  if (typeof opener === "string") {
    const named = (name: string) =>
      [...tab.querySelectorAll<HTMLElement>("[data-opens]")].find(
        (element) => element.dataset.opens === name,
      );
    target =
      named(opener) ??
      named(opener.replace(/^agent:/, "layer:")) ??
      (/^(agent|layer):/.test(opener)
        ? find('[data-region="stack-board"] [tabindex="0"]')
        : undefined);
  } else if (opener?.isConnected) {
    target = opener;
  }
  target ??= find('[data-region="rail"]') ?? find('[data-region="header"] button');
  target?.focus();
}

// Gives the focus to the start of the screen that opened: the element that the
// screen marks with `data-screen-start`, or the decisions region when no
// open decision needs the operator. A screen that a link of the header opens has neither.
function focusScreen(tab: HTMLElement): void {
  const start =
    tab.querySelector<HTMLElement>("[data-screen-start]") ??
    tab.querySelector<HTMLElement>('[data-region="decisions"]');
  start?.focus();
}

export default function V3DeliveryTab({
  view,
  projectId,
  benchId,
  initialView = null,
  shownPlan,
  shownActivity,
  countOn = true,
  isShown = true,
  agentPluginId,
  agentParams,
  onOpenTerminal,
}: {
  view: DeliveryV3View;
  projectId: string;
  benchId: number;
  initialView?: V3TabView | null;
  // The plan that the bench showed before the plan of the record: a screen
  // fixture gives it, so the plan confirmation marks what changed.
  shownPlan?: DeliveryV3Plan | undefined;
  // What the agents do right now, from a screen fixture. The tab reads it from
  // the bench while its clock counts on.
  shownActivity?: DeliveryV3Activity | null | undefined;
  countOn?: boolean;
  // Whether the Delivery tab is the selected tab of the bench.
  isShown?: boolean;
  // The agent plugin chosen at set-up (undefined for the default one), and
  // the model and the effort that the bench keeps, for the relaunch.
  agentPluginId?: string | undefined;
  agentParams?: DeliveryAgentParams | undefined;
  // Opens the terminal of the session of the bench.
  onOpenTerminal?: (() => void) | undefined;
}) {
  const [opened, setOpened] = useState<V3TabView | null>(initialView);
  // The digest of the change of the ledger that the operator opened, or null.
  // The dialog shows only while the record holds that change, so a change
  // that the kernel resolves closes it, and a later change does not open it
  // by itself.
  const [openedLedger, setOpenedLedger] = useState<string | null>(null);
  const pendingLedger = view.record.ledger.pending;
  // The opened change left the record: forget it, so the same change that
  // comes back later does not open the dialog by itself.
  if (openedLedger !== null && pendingLedger?.digest !== openedLedger) {
    setOpenedLedger(null);
  }
  const ledgerAccept = useDialogControl(projectId, benchId, api.acceptDeliveryV3Ledger);
  if (ledgerAccept.error !== null && pendingLedger === null) ledgerAccept.clearError();
  const [planOpened, setPlanOpened] = useState(false);
  const proposal = selectProposal(view.record);
  // The proposal left the record: forget that it was open, so a later one does
  // not open the dialog by itself.
  if (planOpened && proposal === null) setPlanOpened(false);
  const planConfirm = useDialogControl(projectId, benchId, api.confirmDeliveryV3Plan);
  if (planConfirm.error !== null && proposal === null) planConfirm.clearError();
  const back = () => setOpened(null);
  const tab = useRef<HTMLElement>(null);
  const focusKeeper = useFocusKeeper(tab, isShown);
  const [opener, setOpener] = useState(() => openerOf(initialView));
  // The link of the header that opened the screen, or null. The header stays
  // while a screen is open, and marks the link of that screen.
  const openerLink = useRef<HTMLElement | null>(null);
  const screenShown = useRef(false);
  // The screen that the tab showed last. The first one is not the result of a
  // press, so it takes no focus.
  const lastOpened = useRef(opened);
  useEffect(() => {
    if (tab.current === null) return;
    if (opened !== null) {
      screenShown.current = true;
      if (opened !== lastOpened.current) focusScreen(tab.current);
      openerLink.current =
        tab.current.querySelector<HTMLElement>('[data-region="header"] [aria-current="page"]') ??
        openerLink.current;
    } else if (screenShown.current) {
      screenShown.current = false;
      focusOpener(tab.current, openerLink.current ?? opener);
      openerLink.current = null;
      // The board read the opener as it mounted. A later screen of the header
      // must not open the fold of this layer again.
      setOpener(null);
    }
    lastOpened.current = opened;
  }, [opened, opener]);
  // Opens a screen from a control of the board, the strip or the rail.
  const openFrom = (next: V3TabView, from = openerOf(next)) => {
    setOpener(from);
    setOpened(next);
  };
  // A layer opens the merge view when it can merge, else the unit view.
  const openLayer = (unit: string) =>
    openFrom(
      selectUnitFacts(view.record, unit, view.now, view.forgeOrigin).merge !== null
        ? { name: "merge", unit }
        : { name: "unit", unit },
    );
  const confirming = view.record.phase === "awaiting_confirmation";
  // A wound-down delivery starts its host with its `resume` control, so the
  // model dialog sends that control after it saved the new choice.
  const woundDown = view.record.phase === "wound_down";
  const relaunch = useHostRelaunch(
    projectId,
    benchId,
    view.session.state === "live",
    view.record.host.run_seen_at,
    woundDown ? () => api.sendDeliveryV3Control(projectId, benchId, RESUME_REQUEST) : undefined,
  );
  const counts = countOn && isShown;
  const complete = view.record.phase === "complete";
  const summary = showsSummary(view.record);
  const stripShown = opened === null && !confirming && !complete;
  const relaunchError = relaunch.dialog === null ? relaunch.error : null;
  // Only the panel "Agents" and the board show the activity, so the tab reads it
  // while they are on it and an agent runs.
  const readActivity = useV3Activity(
    projectId,
    benchId,
    counts &&
      opened === null &&
      showsAgentPlaces(view.record) &&
      view.record.host.agents.some((agent) => agent.kind === "running"),
  );
  const activity = shownActivity ?? readActivity;
  return (
    <V3SentControlsProvider key={view.record.delivery_id}>
      <section
        ref={tab}
        aria-label="Delivery"
        data-testid="v3-delivery-tab"
        className="flex h-full min-h-0 flex-col gap-4 rounded-control"
        {...focusKeeper}
      >
        <V3Header
          record={view.record}
          now={view.now}
          countOn={counts}
          current={
            opened === null ||
            opened.name === "unit" ||
            opened.name === "merge" ||
            opened.name === "decisions"
              ? null
              : opened.name
          }
          onOpenMap={() => setOpened({ name: "map", unit: null })}
          onOpenDigest={confirming ? undefined : () => setOpened({ name: "digest" })}
          onOpenAdjustments={
            takesAdjustments(view.record) ? () => setOpened({ name: "adjustments" }) : undefined
          }
          onOpenSteer={
            steerScreenOffers(view.record) ? () => setOpened({ name: "steer" }) : undefined
          }
        />
        <SessionLine
          view={view}
          countOn={counts}
          onOpenTerminal={onOpenTerminal}
          onRelaunch={relaunch.relaunch}
          isRelaunching={relaunch.isStarting}
          relaunchError={stripShown ? null : relaunchError}
        />
        {isShown && relaunch.dialog !== null && (
          <RelaunchDialog
            kind={relaunch.dialog}
            silence={silenceText(view.record.host.run_seen_at, view.now)}
            onOpenTerminal={onOpenTerminal}
            projectId={projectId}
            agentPluginId={agentPluginId}
            savedParams={agentParams}
            pluginError={relaunch.pluginError}
            error={relaunch.error}
            isStarting={relaunch.isStarting}
            onClose={relaunch.close}
            onStart={relaunch.startWith}
          />
        )}
        {isShown && openedLedger !== null && pendingLedger?.digest === openedLedger && (
          <LedgerChange view={view} accept={ledgerAccept} onClose={() => setOpenedLedger(null)} />
        )}
        {isShown && planOpened && proposal !== null && (
          <ProposedPlan
            view={view}
            proposal={proposal}
            confirmation={planConfirm}
            onClose={() => setPlanOpened(false)}
          />
        )}
        {/* The map, the adjustments and the steer screen hide the plan and keep
            it mounted, so the edits, the plan that the operator saw and the
            sent confirmation stay. */}
        {confirming &&
          (opened === null || ["map", "adjustments", "steer"].includes(opened.name)) && (
            <div className={opened === null ? "contents" : "hidden"}>
              <PlanConfirmation
                view={view}
                projectId={projectId}
                benchId={benchId}
                shownPlan={shownPlan}
              />
            </div>
          )}
        {opened === null && !confirming && (
          // The strip can be as high as the tab, with a decision and its options.
          // So the strip and the board scroll as one, and the board keeps a height
          // that shows its stacks (#2196).
          <div
            data-testid="v3-delivery-body"
            className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto"
          >
            {stripShown && (
              <NeedsYouStrip
                view={view}
                countOn={counts}
                projectId={projectId}
                benchId={benchId}
                onOpenLedger={() => setOpenedLedger(pendingLedger?.digest ?? null)}
                onOpenPlan={() => setPlanOpened(true)}
                onOpenTerminal={onOpenTerminal}
                onRelaunch={relaunch.relaunch}
                onChangeModel={relaunch.changeModel}
                onModelRefused={relaunch.askModel}
                isRelaunching={relaunch.isStarting}
                relaunchError={relaunchError}
                ledgerError={
                  openedLedger !== null || ledgerAccept.error === null
                    ? null
                    : `The accept of ledger ${shortId(ledgerAccept.error.request.digest)} failed: ${ledgerAccept.error.message}`
                }
                planError={
                  planOpened || planConfirm.error === null
                    ? null
                    : `The confirmation of plan ${shortId(planConfirm.error.request.plan_hash)} failed: ${planConfirm.error.message}`
                }
              />
            )}
            {showsAgentPlaces(view.record) && (
              <AgentPlaces
                view={view}
                activity={activity}
                countOn={counts}
                onSelectUnit={(unit) => openFrom({ name: "unit", unit }, agentOpener(unit))}
              />
            )}
            <div className="flex min-h-80 flex-1 shrink-0 flex-col items-start gap-4 lg:flex-row">
              {summary ? (
                <V3Summary record={view.record} />
              ) : (
                <StackBoard
                  record={view.record}
                  now={view.now}
                  activity={activity}
                  forgeOrigin={view.forgeOrigin}
                  countOn={counts}
                  shownUnit={opener?.startsWith("layer:") ? opener.slice("layer:".length) : null}
                  onSelect={openLayer}
                />
              )}
              <V3Rail
                view={view}
                projectId={projectId}
                benchId={benchId}
                onOpenDecision={(decision) => openFrom({ name: "decisions", decision })}
                atEnd={summary}
              />
            </div>
          </div>
        )}
        {opened?.name === "unit" && (
          <UnitView
            view={view}
            projectId={projectId}
            benchId={benchId}
            unit={opened.unit}
            onBack={back}
          />
        )}
        {opened?.name === "merge" && (
          <MergeOnForge
            view={view}
            unit={opened.unit}
            onBack={back}
            onOpenTimeline={() => setOpened({ name: "unit", unit: opened.unit })}
          />
        )}
        {opened?.name === "decisions" && (
          <V3DecisionsView
            key={opened.decision ?? ""}
            view={view}
            projectId={projectId}
            benchId={benchId}
            decision={opened.decision}
            onBack={back}
          />
        )}
        {opened?.name === "map" && (
          <DependencyMap
            record={view.record}
            now={view.now}
            forgeOrigin={view.forgeOrigin}
            initialUnit={opened.unit}
            backLabel={confirming ? "Back to the plan" : "Back to the board"}
            onBack={back}
          />
        )}
        {opened?.name === "adjustments" && (
          <AdjustmentsView
            view={view}
            projectId={projectId}
            benchId={benchId}
            backLabel={confirming ? "Back to the plan" : "Back to the board"}
            onBack={back}
            isShown={isShown}
          />
        )}
        {opened?.name === "steer" && (
          <SteerView
            view={view}
            projectId={projectId}
            benchId={benchId}
            onBack={back}
            onModelRefused={relaunch.askModel}
          />
        )}
        {isShown && opened?.name === "digest" && (
          <V3Digest
            view={view}
            projectId={projectId}
            benchId={benchId}
            onBack={back}
            onOpenUnit={(unit) => setOpened({ name: "unit", unit })}
          />
        )}
      </section>
    </V3SentControlsProvider>
  );
}
