import type { IpcMain } from "electron";
import type { UpdaterController } from "./updater-controller.js";

/** The channel that carries each new state to the page of each window. */
export const UPDATES_STATE_CHANNEL = "updates:onState";

/** Answer the calls of `window.roubo.updates` (`preload.cts`). */
export function registerUpdatesIpc(
  ipcMain: Pick<IpcMain, "handle">,
  updater: Pick<
    UpdaterController,
    | "getState"
    | "check"
    | "setChannel"
    | "chooseTarget"
    | "cancelReady"
    | "applyNow"
    | "getNotes"
    | "markNotesShown"
  >,
): void {
  ipcMain.handle("updates:getState", () => updater.getState());
  ipcMain.handle("updates:check", () => updater.check());
  ipcMain.handle("updates:setChannel", (_event, channel: RouboUpdatesState["channel"]) =>
    updater.setChannel(channel),
  );
  ipcMain.handle("updates:chooseTarget", (_event, version: string) =>
    updater.chooseTarget(version),
  );
  ipcMain.handle("updates:cancelReady", () => updater.cancelReady());
  ipcMain.handle("updates:applyNow", () => updater.applyNow());
  ipcMain.handle("updates:getNotes", (_event, version: string) => updater.getNotes(version));
  ipcMain.handle("updates:markNotesShown", (_event, version: string) =>
    updater.markNotesShown(version),
  );
}
