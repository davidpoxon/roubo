import { afterEach, describe, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { axe } from "vitest-axe";
import Callout from "./Callout";
import { expectNoAxeFindings } from "../../test/axe";

afterEach(() => {
  cleanup();
});

describe("Callout: axe-core", () => {
  it("has no axe findings for each variant", async () => {
    const { container } = render(
      <div>
        <Callout title="Component 'database' failed to start" role="alert">
          Port 1434 in use. Stop the other process or change ports.database in roubo.yaml.
        </Callout>
        <Callout variant="success" title="Plugin installed" />
        <Callout variant="success">Saved.</Callout>
        <Callout variant="neutral" title="4 windows are open" role="status">
          Roubo allows up to 8.
        </Callout>
      </div>,
    );
    expectNoAxeFindings(await axe(container));
  });
});
