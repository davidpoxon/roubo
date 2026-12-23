// @vitest-environment jsdom
import { afterEach, describe, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { axe } from "vitest-axe";
import { Button } from "react-aria-components";
import { Menu, MenuItem, MenuPopover, MenuTrigger } from "./Menu";
import { expectNoAxeFindings } from "../../test/axe";

afterEach(() => {
  cleanup();
});

function Example() {
  return (
    <MenuTrigger defaultOpen>
      <Button>Actions</Button>
      <MenuPopover className="w-52">
        <Menu aria-label="Bench actions" className="py-0">
          <MenuItem id="open">Open in editor</MenuItem>
          <MenuItem id="copy" className="font-mono">
            Copy branch
          </MenuItem>
          <MenuItem id="archive" isDisabled>
            Archive
          </MenuItem>
        </Menu>
      </MenuPopover>
    </MenuTrigger>
  );
}

describe("Menu: axe-core", () => {
  it("has no axe findings when open", async () => {
    render(<Example />);
    await screen.findByRole("menu");
    expectNoAxeFindings(await axe(document.body));
  });
});
