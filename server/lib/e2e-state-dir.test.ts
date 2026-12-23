import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { stateWipeRefusal } from "./e2e-state-dir.js";

// #1839: `/test/__reset` wipes the state directory of the server. A local e2e
// run used the dev state directory of the developer, `~/.roubo-dev/<checkout>`,
// and removed the registered projects and benches. The reset now runs only on
// a state directory that is not the one of the account.

const made: string[] = [];

function tempDir(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roubo-e2e-state-dir-")));
  made.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// Whether the file system takes two spellings of a name that differ only in
// letter case for one file, as the default one of macOS does.
const caseInsensitiveFs = fs.existsSync(os.tmpdir().toUpperCase());

describe("stateWipeRefusal", () => {
  it("allows the dev state directory below a throwaway home", () => {
    const home = path.join(tempDir(), "home");
    const throwaway = path.join(tempDir(), "roubo-e2e-home");

    expect(
      stateWipeRefusal(path.join(throwaway, ".roubo-dev", "roubo"), {
        production: false,
        accountHome: home,
      }),
    ).toBeNull();
  });

  it("refuses when ROUBO_PRODUCTION is set", () => {
    const throwaway = path.join(tempDir(), "roubo-e2e-home");

    expect(
      stateWipeRefusal(path.join(throwaway, ".roubo-dev", "roubo"), {
        production: true,
        accountHome: null,
      }),
    ).toBe("wipePersistedTestState refuses to run when ROUBO_PRODUCTION is set");
  });

  it("refuses the production state directory of the account", () => {
    const home = path.join(tempDir(), "home");

    expect(
      stateWipeRefusal(path.join(home, ".roubo"), { production: false, accountHome: home }),
    ).toMatch(/refuses to wipe a non-dev roubo dir/);
  });

  it("refuses the dev state directory of the account", () => {
    const home = path.join(tempDir(), "home");
    const rouboDir = path.join(home, ".roubo-dev", "roubo");

    expect(stateWipeRefusal(rouboDir, { production: false, accountHome: home })).toBe(
      `wipePersistedTestState refuses to wipe the state directory of this account: ${rouboDir}. Start the server of an e2e run with a throwaway home directory, as playwright.config.ts does.`,
    );
  });

  it("refuses a dev-shaped directory below the production state directory of the account", () => {
    const home = path.join(tempDir(), "home");

    expect(
      stateWipeRefusal(path.join(home, ".roubo", "workspaces", ".roubo-dev", "x"), {
        production: false,
        accountHome: home,
      }),
    ).toMatch(/refuses to wipe the state directory of this account/);
  });

  it("refuses the dev state directory of the account through a link to its home", () => {
    const root = tempDir();
    const home = path.join(root, "home");
    fs.mkdirSync(path.join(home, ".roubo-dev", "roubo"), { recursive: true });
    const alias = path.join(root, "alias");
    fs.symlinkSync(home, alias);

    expect(
      stateWipeRefusal(path.join(alias, ".roubo-dev", "roubo"), {
        production: false,
        accountHome: home,
      }),
    ).toMatch(/refuses to wipe the state directory of this account/);
  });

  it("refuses a checkout directory whose name starts with two dots", () => {
    const home = path.join(tempDir(), "home");

    expect(
      stateWipeRefusal(path.join(home, ".roubo-dev", "..x"), {
        production: false,
        accountHome: home,
      }),
    ).toMatch(/refuses to wipe the state directory of this account/);
  });

  it.runIf(caseInsensitiveFs)(
    "refuses the dev state directory of the account in another letter case",
    () => {
      const root = tempDir();
      const home = path.join(root, "Home");
      fs.mkdirSync(path.join(home, ".roubo-dev", "roubo"), { recursive: true });

      expect(
        stateWipeRefusal(path.join(root, "home", ".roubo-dev", "roubo"), {
          production: false,
          accountHome: home,
        }),
      ).toMatch(/refuses to wipe the state directory of this account/);
    },
  );

  it("refuses the dev state directory of the account when it is a link to another directory", () => {
    const root = tempDir();
    const home = path.join(root, "home");
    const elsewhere = path.join(root, "elsewhere");
    fs.mkdirSync(path.join(elsewhere, "roubo"), { recursive: true });
    fs.mkdirSync(home);
    fs.symlinkSync(elsewhere, path.join(home, ".roubo-dev"));

    expect(
      stateWipeRefusal(path.join(home, ".roubo-dev", "roubo"), {
        production: false,
        accountHome: home,
      }),
    ).toMatch(/refuses to wipe the state directory of this account/);
  });

  it.runIf(caseInsensitiveFs)(
    "refuses the dev state directory of the account when the disk holds it in another letter case",
    () => {
      const home = path.join(tempDir(), "home");
      fs.mkdirSync(path.join(home, ".Roubo-Dev", "roubo"), { recursive: true });

      expect(
        stateWipeRefusal(path.join(home, ".roubo-dev", "roubo"), {
          production: false,
          accountHome: home,
        }),
      ).toMatch(/refuses to wipe the state directory of this account/);
    },
  );

  it("does not take a sibling of the dev directory of the account for it", () => {
    const home = path.join(tempDir(), "home");

    expect(
      stateWipeRefusal(path.join(home, ".roubo-dev-e2e", ".roubo-dev", "roubo"), {
        production: false,
        accountHome: home,
      }),
    ).toBeNull();
  });

  it("falls back to the shape of the path when the home of the account is not known", () => {
    const throwaway = path.join(tempDir(), "roubo-e2e-home");

    expect(
      stateWipeRefusal(path.join(throwaway, ".roubo-dev", "roubo"), {
        production: false,
        accountHome: null,
      }),
    ).toBeNull();
  });
});
