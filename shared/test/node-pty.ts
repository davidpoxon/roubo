import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Put the `spawn-helper` of node-pty for one platform below `root`, and give its path. */
export function seedSpawnHelper(
  root: string,
  platform: string,
  arch: string,
  mode: number,
): string {
  const dir = path.join(root, "prebuilds", `${platform}-${arch}`);
  mkdirSync(dir, { recursive: true });
  const helper = path.join(dir, "spawn-helper");
  writeFileSync(helper, "#!/bin/sh\nexit 0\n");
  chmodSync(helper, mode);
  return helper;
}
