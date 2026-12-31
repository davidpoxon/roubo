import type { IpcMain } from "electron";
import type { UpdaterController } from "./updater-controller.js";

/** The channel that carries each new state to the page of each window. */
export const UPDATES_STATE_CHANNEL = "updates:onState";

/** Answer the calls of `window.roubo.updates` (`preload.cts`) that the updater has now. */
export function registerUpdatesIpc(
  ipcMain: Pick<IpcMain, "handle">,
  updater: Pick<UpdaterController, "getState" | "check">,
): void {
  ipcMain.handle("updates:getState", () => updater.getState());
  ipcMain.handle("updates:check", () => updater.check());
}
