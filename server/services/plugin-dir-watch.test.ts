import { expect, it } from "vitest";
import { IGNORED_PATHS } from "./plugin-dir-watch.js";

it.each([
  { file: ".staging/demo/index.js", skipped: true },
  { file: "node_modules", skipped: true },
  { file: "demo/node_modules/left-pad/index.js", skipped: true },
  { file: "demo/logs", skipped: true },
  { file: "demo/logs/plugin.log", skipped: true },
  { file: "demo", skipped: false },
  { file: "logs", skipped: false },
  { file: "demo/dist/logs/index.js", skipped: false },
  { file: "demo/logs.js", skipped: false },
  { file: "demo/node_modules.js", skipped: false },
  { file: "demo/.env", skipped: false },
])("the watch of the plugins folder skips $file: $skipped", ({ file, skipped }) => {
  expect(IGNORED_PATHS.test(file)).toBe(skipped);
});
