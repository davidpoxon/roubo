// @vitest-environment jsdom
import { afterEach, describe, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { axe } from "vitest-axe";
import Button from "./Button";
import type { ButtonVariant } from "./styles";
import { expectNoAxeFindings } from "../../test/axe";

const VARIANTS: ButtonVariant[] = ["primary", "secondary", "danger"];

afterEach(() => {
  cleanup();
});

describe("Button: axe-core", () => {
  for (const variant of VARIANTS) {
    it(`has no axe findings for ${variant}`, async () => {
      const { container } = render(
        <div>
          <Button variant={variant}>Start</Button>
          <Button variant={variant} isDisabled>
            Start
          </Button>
        </div>,
      );
      expectNoAxeFindings(await axe(container));
    });
  }
});
