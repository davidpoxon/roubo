import type { ReactNode } from "react";
import { Tab, TabList, TabPanel, Tabs } from "react-aria-components";
import {
  SCREEN_FIXTURE_BENCH,
  SCREEN_FIXTURE_PROJECT_ID,
  noFixtureText,
} from "@roubo/shared/delivery-v3/screen-fixture";
import { useScreenFixture } from "../../hooks/useScreenFixture";
import Callout from "../ui/Callout";
import { TAB_CLASS } from "../ui/Tabs";
import VariantBadge from "../VariantBadge";
import SpecBenchSetupModal from "../delivery/SpecBenchSetupModal";
import { DeliveryViewTab } from "./DeliveryTabSwitch";
import { openedDialogOf, openedViewOf, screenFixtureBench } from "./screen-fixture-bench";

function noop(): void {}

// The bench `fixture` of the project `demo` (DCB-WU-028): with ROUBO_E2E=1,
// /projects/demo/benches/fixture?delivery-state=<screen> shows the Delivery
// tab with the fixture of that screen, so the visual check of each prototype
// screen reaches the built screen. The tab draws the fixture with the
// components of the bench page, through the view of the fixture.
//
// A fixture that opens the `setup` dialog (DCB-WU-008) shows the Set up Spec
// Bench dialog of a bench with no delivery, over the tab, in place of the
// view: the dialog is the screen. It creates no bench.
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
              />
            )}
            {state.state === "found" && openedDialogOf(state.fixture) === null && (
              <DeliveryViewTab
                key={state.screen}
                view={state.view}
                bench={bench}
                initialView={openedViewOf(state.fixture)}
                countOn={false}
              />
            )}
          </TabPanel>
        </Tabs>
      </div>
    </div>
  );
}
