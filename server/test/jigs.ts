// Jigs for a route test. The jig manager reads and writes the files of the app
// jigs in the state folder, and those of the project jigs in the repository.
import fs from "node:fs";
import path from "node:path";
import { beforeEach } from "vitest";
import type { JigCreateRequest } from "@roubo/shared";
import * as jigManager from "../services/jig-manager.js";
import * as state from "../services/state.js";

export const JIG: JigCreateRequest = {
  name: "My Jig",
  description: "A test jig",
  content: "Hello {{project.name}}\n",
};

/** The folder of the app jigs. */
export const APP_JIGS_DIR = path.join(state.getRouboDir(), "jigs");

/** Give each test of the file no app jig, and settings that name none. */
export function useNoJigs(): void {
  beforeEach(() => {
    fs.rmSync(APP_JIGS_DIR, { recursive: true, force: true });
    state.saveSettings({ theme: "dark" });
    jigManager.invalidateCache();
  });
}
