// The images of a visual case (DCP-WU-020): the keyboard, and what shows for an
// image that is absent or that the server cannot give. The card with its images
// is in DecisionCard.test.tsx.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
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

// The image in the frame of the built screen, which is the first one.
const builtImage = () => screen.getAllByRole("presentation", { hidden: true })[0];

afterEach(() => {
  vi.useRealTimers();
});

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

  it("keeps both images loaded, so a change of tab reads none again", async () => {
    renderImages();
    await userEvent.click(screen.getByRole("button", { name: /built image/ }));
    const built = screen.getByRole("img", { name: "The built screen" });
    await userEvent.click(screen.getByRole("tab", { name: "Prototype" }));
    expect(screen.getByRole("img")).toHaveAccessibleName("The prototype");
    await userEvent.click(screen.getByRole("tab", { name: "Built" }));
    expect(screen.getByRole("img", { name: "The built screen" })).toBe(built);
  });

  it("adds the size of an image to its file once the browser knows it", () => {
    renderImages();
    const image = builtImage();
    Object.defineProperties(image, {
      naturalWidth: { value: 1440 },
      naturalHeight: { value: 900 },
    });
    fireEvent.load(image);
    expect(screen.getByText("built.png · 1440 × 900")).toBeInTheDocument();
  });

  it("says that an image cannot be read, and reads it again until the server gives it", () => {
    vi.useFakeTimers();
    renderImages();
    const text = "The built image cannot be read.";
    let failed = builtImage();
    fireEvent.error(failed);
    for (let attempt = 2; attempt <= 3; attempt += 1) {
      act(() => vi.advanceTimersByTime(4999));
      expect(builtImage()).toBe(failed);
      act(() => vi.advanceTimersByTime(1));
      expect(builtImage()).not.toBe(failed);
      expect(screen.getByText(text)).toBeInTheDocument();
      failed = builtImage();
      fireEvent.error(failed);
    }
    act(() => vi.advanceTimersByTime(5000));
    // A slow read is not dropped, and an image that came is not read again.
    const last = builtImage();
    act(() => vi.advanceTimersByTime(60_000));
    expect(builtImage()).toBe(last);
    fireEvent.load(last);
    expect(screen.queryByText(text)).toBeNull();
    act(() => vi.advanceTimersByTime(60_000));
    expect(builtImage()).toBe(last);
  });
});
