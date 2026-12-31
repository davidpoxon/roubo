import { contextBridge, ipcRenderer } from "electron";
import type { RecoveryBridge } from "./recovery-window.js";

// The page of the recovery window has these four calls only, and none of `preload.cts`.
const api: RecoveryBridge = {
  getState: () => ipcRenderer.invoke("recovery:getState") as ReturnType<RecoveryBridge["getState"]>,
  chooseTarget: (version) => ipcRenderer.invoke("recovery:chooseTarget", version) as Promise<void>,
  applyNow: () => ipcRenderer.invoke("recovery:applyNow") as Promise<void>,
  tryAgain: () => ipcRenderer.invoke("recovery:tryAgain") as Promise<void>,
};

contextBridge.exposeInMainWorld("rouboRecovery", api);
