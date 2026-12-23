import { Router } from "express";
import type { MigrationStatusResponse } from "@roubo/shared";
import * as migrate from "../services/migrate.js";

const router = Router();

/**
 * The one-time banner of the github.com migration (IP-FR-027): which variant
 * to show, or none. The client reads it at start.
 */
router.get("/status", (_req, res) => {
  const body: MigrationStatusResponse = { banner: migrate.getBanner() };
  res.json(body);
});

/**
 * Dismiss the banner. `at` names the migration record that the user saw, so a
 * dismissal that arrives after a later migration does not hide the new banner.
 */
router.post("/banner/dismiss", (req, res) => {
  const at = (req.body as { at?: unknown } | undefined)?.at;
  if (typeof at !== "string" || at.length === 0) {
    res.status(400).json({ error: "at is required", code: "invalid-input" });
    return;
  }
  if (!migrate.dismissBanner(at)) {
    res.status(409).json({ error: "No migration banner with that key", code: "stale-banner" });
    return;
  }
  res.status(204).end();
});

export default router;
