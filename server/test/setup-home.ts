import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";

// Each test file gets its own throwaway home directory, set before any module
// of the test loads. `server/services/state.ts` resolves the state directory
// from the home directory once, at import, so without this a test that keeps a
// real write function writes to the developer's `~/.roubo-dev/<checkout>`,
// which a running dev server and every other test worker share (#1838).
//
// The home directory is the seam, not a variable of our own, because it also
// covers every other path under it (the user plugins root, the git config) and
// leaves a test that mocks `os.homedir()` as it is.
//
// `os.homedir()` follows `HOME` in a forked worker, which is the pool that
// Vitest uses here, and not in a worker thread. The check below fails the file
// if the pool ever changes, because the tests would then write to the real home.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-test-home-"));
process.env.HOME = home;
process.env.USERPROFILE = home;
if (os.homedir() !== home) {
  throw new Error(
    "The throwaway home directory did not take effect, so this test file would use the real one. Run the tests with the forks pool.",
  );
}

afterAll(() => {
  fs.rmSync(home, { recursive: true, force: true });
});
