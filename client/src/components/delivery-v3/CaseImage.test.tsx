// The images of a visual case (DCP-WU-020): the keyboard, and what shows for an
// image that is absent or that the server cannot give. The card with its images
// is in DecisionCard.test.tsx.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { CaseImages as CaseImagesModel } from "@roubo/shared/delivery-v3/selectors/decisions";
import CaseImages from "./CaseImage";

function renderImages(patch: Partial<CaseImagesModel> = {}) {
  return render(
    <CaseImages
      images={{
        built: "images/built.png",
        prototype: "images/prototype.png",
        reason: null,
        ...patch,
      }}
      name="TC-013"
      deliveryId="demo-delivery-3"
      decisionId="D-5"
      projectId="demo"
      benchId={4}
    />,
  );
}

describe("CaseImages", () => {
  it("DCP-TC-059 opens the two images with the keyboard, and gives the focus back to the frame", async () => {
    renderImages();
    await userEvent.tab();
    const built = screen.getByRole("button", { name: "Open the built image at full size" });
    expect(built).toHaveFocus();
    expect(built).toHaveAttribute("data-focus-visible", "true");
    expect(built).toHaveClass("focus-visible:ring-focus-ring");

    await userEvent.keyboard("{Enter}");
    const dialog = screen.getByRole("dialog", { name: "Images of TC-013" });
    expect(within(dialog).getByRole("tab", { name: "Built" })).toHaveFocus();

    await userEvent.keyboard("{ArrowRight}");
    expect(within(dialog).getByRole("tab", { name: "Prototype" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(built).toHaveFocus());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("gives the reason for one absent image on the card and on its tab", async () => {
    renderImages({ prototype: null, reason: "The prototype has no such screen." });
    expect(screen.getByText("The prototype has no such screen.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /built image/ }));
    await userEvent.click(screen.getByRole("tab", { name: "Prototype" }));
    expect(screen.getByRole("tabpanel", { name: "Prototype" })).toHaveTextContent(
      "No image: The prototype has no such screen.",
    );
  });

  it("gives another address to the image of another delivery and to another file", () => {
    // The browser shows the image of an address again with no request.
    const srcOf = (deliveryId: string, built: string) => {
      const { unmount } = render(
        <CaseImages
          images={{ built, prototype: null, reason: null }}
          name="TC-013"
          deliveryId={deliveryId}
          decisionId="D-5"
          projectId="demo"
          benchId={4}
        />,
      );
      const image = screen.getByRole("presentation", { hidden: true });
      const src = image.getAttribute("src");
      unmount();
      return src;
    };
    const addresses = [
      srcOf("delivery-1", "images/a.png"),
      srcOf("delivery-2", "images/a.png"),
      srcOf("delivery-1", "images/b.png"),
    ];
    expect(new Set(addresses).size).toBe(3);
  });

  it("adds the size of an image to its file once the browser knows it", () => {
    renderImages();
    const built = screen.getByRole("button", { name: /built image/ });
    const image = within(built).getByRole("presentation", { hidden: true });
    Object.defineProperties(image, {
      naturalWidth: { value: 1440 },
      naturalHeight: { value: 900 },
    });
    fireEvent.load(image);
    expect(built).toHaveTextContent("built.png · 1440 × 900");
  });

  it("says that an image cannot be read when the server does not give it", () => {
    renderImages();
    const built = screen.getByRole("button", { name: /built image/ });
    fireEvent.error(within(built).getByRole("presentation", { hidden: true }));
    expect(built).toHaveTextContent("The built image cannot be read.");
  });
});
