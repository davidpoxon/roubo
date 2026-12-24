import fs from "node:fs";

/** Do `action` while no write of this file of the app can finish. */
export async function whileWriteFails<T>(file: string, action: () => Promise<T>): Promise<T> {
  // A write goes to this name first, so a folder with the name refuses it.
  const temporary = `${file}.tmp`;
  fs.mkdirSync(temporary);
  try {
    return await action();
  } finally {
    fs.rmdirSync(temporary);
  }
}
