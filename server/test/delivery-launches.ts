// The launches of the main session of a delivery, taken at the launch port: the
// launcher runs as in the app, and no agent starts.
import { afterEach, beforeEach } from "vitest";
import {
  resetDeliveryLaunchExecutor,
  setDeliveryLaunchExecutor,
  type DeliveryLaunchRequest,
  type DeliveryLaunchResult,
} from "../services/delivery-session-launcher.js";

export interface DeliveryLaunches {
  /** What the launcher asked the port to start, oldest first. */
  requests: DeliveryLaunchRequest[];
  /** What the port does with a launch. Each test starts with one that opens the session `host-2`. */
  start: (request: DeliveryLaunchRequest) => Promise<DeliveryLaunchResult>;
}

/** Give each test of the file a launch port that keeps each request. */
export function useDeliveryLaunches(): DeliveryLaunches {
  const launches: DeliveryLaunches = { requests: [], start: async () => ({}) };
  beforeEach(() => {
    launches.requests = [];
    launches.start = async () => ({ sessionId: "host-2" });
    setDeliveryLaunchExecutor({
      launch: (request) => {
        launches.requests.push(request);
        return launches.start(request);
      },
    });
  });
  afterEach(resetDeliveryLaunchExecutor);
  return launches;
}
