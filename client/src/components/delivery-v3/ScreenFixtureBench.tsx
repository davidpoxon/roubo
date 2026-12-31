import type { ReactNode } from "react";
import { Tab, TabList, TabPanel, Tabs } from "react-aria-components";
import {
  SCREEN_FIXTURE_BENCH,
  SCREEN_FIXTURE_BENCH_ID,
  SCREEN_FIXTURE_PROJECT_ID,
  noFixtureText,
  type ScreenFixture,
  type ScreenFixtureResponse,
} from "@roubo/shared/delivery-v3/screen-fixture";
import { silenceText } from "@roubo/shared/delivery-v3/selectors/host";
import { selectDecisionCards } from "@roubo/shared/delivery-v3/selectors/decisions";
import { selectLedgerChange } from "@roubo/shared/delivery-v3/selectors/ledger";
import { useScreenFixture } from "../../hooks/useScreenFixture";
import Callout from "../ui/Callout";
import { TAB_CLASS } from "../ui/Tabs";
import VariantBadge from "../VariantBadge";
import SpecBenchSetupModal from "../delivery/SpecBenchSetupModal";
import { CaseImagesDialog } from "./CaseImage";
import { DeliveryViewTab } from "./DeliveryTabSwitch";
import { LedgerChangeDialog } from "./LedgerChange";
import RelaunchDialog from "./RelaunchDialog";
import { openedDialogOf, openedViewOf, screenFixtureBench } from "./screen-fixture-bench";

function noop(): void {}

// Whether the dialog of the fixture is the screen, with no view behind it.
function dialogIsScreen(fixture: ScreenFixture): boolean {
  const dialog = openedDialogOf(fixture);
  return dialog === "setup" || dialog === "images";
}

// The change view of the changed ledger of the fixture's record, or null.
function fixtureLedger(view: Extract<ScreenFixtureResponse, { found: true }>["view"]) {
  return view.contract === "v3" ? selectLedgerChange(view.record, view.now) : null;
}

// How long the host of the fixture's record gives no sign of life, at the time
// of the record.
function fixtureSilence(view: Extract<ScreenFixtureResponse, { found: true }>["view"]): string {
  return view.contract === "v3" ? silenceText(view.record.host.run_seen_at, view.now) : "";
}

// The bench `fixture` of the project `demo` (DCB-WU-028): with ROUBO_E2E=1,
// /projects/demo/benches/fixture?delivery-state=<screen> shows the Delivery
// tab with the fixture of that screen, so a browser test or a developer opens
// a screen with no delivery behind it. The tab draws the fixture with the
// components of the bench page, through the view of the fixture.
//
// A fixture that opens the `setup` dialog (DCB-WU-008) shows the Set up Spec
// Bench dialog of a bench with no delivery, over the tab, in place of the
// view: the dialog is the screen. It creates no bench, and it opens on the
// specification of the fixture. A fixture that opens the `relaunch` or the
// `relaunch-model` dialog (DCB-WU-011) shows the dialog of the relaunch of
// the host of its record over the tab of that record, the board of a stopped
// host. It starts no session. A fixture that opens the `ledger` dialog
// (DCB-WU-030) shows the change view of the changed ledger of its record
// the same way, over the delivery that the change holds. It sends no accept.
//
// A fixture that opens the `images` dialog (DCP-WU-020) shows the two images of
// a visual case at full size, in place of the view: the dialog is the screen.
//
// The fixture bench has no workspace, no session and no other tab. Without a
// fixture bench on the server, or with no `delivery-state`, the page shows
// `fallback`, the bench page as for any other bench.

export default function ScreenFixtureBench({ fallback }: { fallback: ReactNode }) {
  const state = useScreenFixture();
  if (state.state === "off") return <>{fallback}</>;
  const fixture = state.state === "found" ? state.fixture : undefined;
  const bench = screenFixtureBench(fixture);

  return (
    <div data-testid="screen-fixture-bench" className="p-8 flex flex-col flex-1 min-h-0">
      <div className="flex items-center gap-3 mb-8">
        <h2 className="text-20 font-semibold text-text-primary">Bench {SCREEN_FIXTURE_BENCH}</h2>
        <VariantBadge variant={bench.variant} />
      </div>
      <div className="flex flex-col flex-1 min-h-0">
        <Tabs className="flex flex-col flex-1 min-h-0" selectedKey="delivery">
          <TabList className="flex gap-1 border-b border-border mb-6">
            <Tab id="delivery" className={TAB_CLASS}>
              Delivery
            </Tab>
          </TabList>
          <TabPanel
            id="delivery"
            data-screen={state.screen}
            className="outline-none overflow-auto flex-1"
          >
            {state.state === "pending" && (
              <p role="status" className="text-13 text-text-secondary">
                Reading the fixture of {state.screen}...
              </p>
            )}
            {state.state === "missing" && (
              <p data-testid="screen-fixture-missing" className="text-13 text-text-secondary">
                {noFixtureText(state.screen)}
              </p>
            )}
            {state.state === "invalid" && (
              <Callout role="alert" title="The fixture cannot be read">
                <p>{state.error}</p>
              </Callout>
            )}
            {state.state === "found" && openedDialogOf(state.fixture) === "setup" && (
              <SpecBenchSetupModal
                isOpen
                onClose={noop}
                projectId={SCREEN_FIXTURE_PROJECT_ID}
                onConfirm={noop}
                initialSpecSlug={state.fixture.spec?.slug}
              />
            )}
            {state.state === "found" &&
              (openedDialogOf(state.fixture) === "relaunch" ||
                openedDialogOf(state.fixture) === "relaunch-model") && (
                <RelaunchDialog
                  kind={openedDialogOf(state.fixture) === "relaunch" ? "live" : "model"}
                  silence={fixtureSilence(state.view)}
                  onOpenTerminal={noop}
                  projectId={SCREEN_FIXTURE_PROJECT_ID}
                  agentPluginId={undefined}
                  savedParams={undefined}
                  pluginError={null}
                  error={null}
                  isStarting={false}
                  onClose={noop}
                  onStart={noop}
                />
              )}
            {state.state === "found" && openedDialogOf(state.fixture) === "ledger" && (
              <FixtureLedger view={state.view} />
            )}
            {state.state === "found" && openedDialogOf(state.fixture) === "images" && (
              <FixtureImages view={state.view} decision={state.fixture.open?.subject ?? null} />
            )}
            {state.state === "found" && !dialogIsScreen(state.fixture) && (
              <DeliveryViewTab
                key={state.screen}
                view={state.view}
                bench={bench}
                initialView={openedViewOf(state.fixture)}
                shownPlan={state.fixture.shown ?? undefined}
                shownActivity={state.fixture.activity}
                countOn={false}
                onOpenTerminal={noop}
              />
            )}
          </TabPanel>
        </Tabs>
      </div>
    </div>
  );
}

// The two images of the visual case that the fixture opens. A decision that is
// no visual case shows nothing.
function FixtureImages({
  view,
  decision,
}: {
  view: Extract<ScreenFixtureResponse, { found: true }>["view"];
  decision: string | null;
}) {
  if (view.contract !== "v3") return null;
  const { waiting, judging, decided, closed } = selectDecisionCards(view.record);
  const card = [...waiting, ...judging, ...decided, ...closed].find(({ id }) => id === decision);
  if (card === undefined || card.images === null) return null;
  return (
    <CaseImagesDialog
      images={card.images}
      name={card.caseId ?? card.id}
      deliveryId={view.record.delivery_id}
      decisionId={card.id}
      projectId={SCREEN_FIXTURE_PROJECT_ID}
      benchId={SCREEN_FIXTURE_BENCH_ID}
      onClose={noop}
    />
  );
}

// The change view of the fixture's changed ledger. A fixture record with no
// change shows nothing.
function FixtureLedger({
  view,
}: {
  view: Extract<ScreenFixtureResponse, { found: true }>["view"];
}) {
  const change = fixtureLedger(view);
  if (change === null) return null;
  return (
    <LedgerChangeDialog
      change={change}
      state={null}
      isSending={false}
      error={null}
      onAccept={noop}
      onClose={noop}
    />
  );
}
