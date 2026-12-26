// The images of a visual case of a delivery (DCP-WU-020). The kernel keeps them
// in the `images` folder of the delivery, `delivery/<delivery id>/images` below
// the spec folder, with a folder for each dispatch. The record names each one by
// its path from the folder of the delivery, such as
// `images/<dispatch id>/<case>-built.png`. The record is not trusted: a path that
// leaves the `images` folder, also through a symlink, names no image.
import fs from "node:fs";
import path from "node:path";
import type { Response } from "express";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import {
  CASE_IMAGE_SIDES,
  type CaseImageSide,
} from "@roubo/shared/delivery-v3/selectors/decisions";
import { assertRealpathWithin, resolveWithin } from "./safe-path.js";

const IMAGES_FOLDER = "images";

// The files that the route serves. An SVG is not one of them: it can hold a
// script, which runs when the operator opens the address of the image.
const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".webp"];

/** The side that a path parameter names, or null. */
export function caseImageSideOf(side: unknown): CaseImageSide | null {
  return CASE_IMAGE_SIDES.find((name) => name === side) ?? null;
}

/**
 * The real path of the image `imagePath` of the delivery in `deliveryFolder`,
 * or null when the path names no image file in the `images` folder of it.
 */
function deliveryImageFile(deliveryFolder: string, imagePath: string): string | null {
  try {
    const images = resolveWithin(deliveryFolder, IMAGES_FOLDER);
    // A symlink in place of a folder could make another folder the root, such
    // as the one of another delivery.
    if (![deliveryFolder, images].every((dir) => fs.lstatSync(dir).isDirectory())) return null;
    const file = resolveWithin(images, path.resolve(deliveryFolder, imagePath));
    assertRealpathWithin(images, file, "image path");
    const real = fs.realpathSync(file);
    if (!IMAGE_EXTENSIONS.includes(path.extname(real).toLowerCase())) return null;
    return fs.statSync(real).isFile() ? real : null;
  } catch {
    // An unsafe path, or a file that is missing or that cannot be read.
    return null;
  }
}

/** The real path of one image of a decision of the record, or null with none. */
export function decisionImageFile(
  record: DeliveryV3Record,
  decisionId: string,
  side: CaseImageSide,
  deliveryFolder: string,
): string | null {
  const decision = record.decisions.find(({ id }) => id === decisionId);
  const imagePath = decision?.images?.[side] ?? null;
  return imagePath === null ? null : deliveryImageFile(deliveryFolder, imagePath);
}

/** Answers with the image, or with 404 when `file` is null or cannot be read. */
export function sendDecisionImage(res: Response, file: string | null): void {
  const notFound = () => res.status(404).json({ error: "Image not found", code: "NOT_FOUND" });
  if (file === null) {
    notFound();
    return;
  }
  res.setHeader("X-Content-Type-Options", "nosniff");
  // The root is the folder of the file, because a workspace is below a folder
  // whose name starts with a dot, and `sendFile` refuses such a path.
  res.sendFile(path.basename(file), { root: path.dirname(file) }, (err) => {
    if (err && !res.headersSent) notFound();
  });
}
