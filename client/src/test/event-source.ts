import { vi } from "vitest";

export interface FakeEventSource {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  onopen: ((event: Event) => void) | null;
  readyState: number;
  close: () => void;
}

/** An open EventSource. `onClose` runs when the client closes it. */
export function openEventSource(onClose: () => void = () => undefined): FakeEventSource {
  const source: FakeEventSource = {
    onmessage: null,
    onerror: null,
    onopen: null,
    readyState: 1,
    close: () => {
      source.readyState = 2;
      onClose();
    },
  };
  return source;
}

/** Each EventSource that the client opens is what `open` gives. */
export function stubEventSource(open: () => FakeEventSource): void {
  vi.stubGlobal(
    "EventSource",
    vi.fn(function FakeEventSourceCtor() {
      return open();
    }),
  );
}

/**
 * The client gets a fake stream. The answer posts the frame that the server sends
 * for bench 3 of `demo` after it accepted the event `seq`.
 */
export function stubDeliveryStream(): (seq: number) => void {
  let source: FakeEventSource | undefined;
  stubEventSource(() => (source = openEventSource()));
  return (seq) => {
    const frame = { type: "delivery", projectId: "demo", benchId: 3, change: "snapshot", seq };
    source?.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
  };
}
