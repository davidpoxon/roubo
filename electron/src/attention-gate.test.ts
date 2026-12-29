import { describe, expect, it, vi } from "vitest";
import { ATTENTION_ID_LIMIT, AttentionGate } from "./attention-gate.js";

function makeGate() {
  const effects = {
    isFocused: vi.fn(() => false),
    notify: vi.fn(),
    badge: vi.fn(),
    requestAttention: vi.fn(),
  };
  return { gate: new AttentionGate(effects), effects };
}

const request = (id?: string) => ({ id, title: "Ready", body: "The bench waits" });

describe("AttentionGate", () => {
  it("asks for attention one time for an id, however many windows send it", () => {
    const { gate, effects } = makeGate();
    expect([1, 2, 3].map(() => gate.request(request("n1")))).toEqual([true, false, false]);
    expect(effects.notify.mock.calls).toEqual([[request("n1")]]);
    expect(effects.badge).toHaveBeenCalledTimes(1);
    expect(effects.requestAttention).toHaveBeenCalledTimes(1);
  });

  it("asks again for another id", () => {
    const { gate, effects } = makeGate();
    for (const id of ["n1", "n2"]) gate.request(request(id));
    expect(effects.notify).toHaveBeenCalledTimes(2);
    expect(effects.badge).toHaveBeenCalledTimes(2);
  });

  it("shows each request without an id, and leaves its badge to the page", () => {
    const { gate, effects } = makeGate();
    gate.request(request());
    gate.request(request());
    expect(effects.notify).toHaveBeenCalledTimes(2);
    expect(effects.badge).not.toHaveBeenCalled();
    expect(effects.requestAttention).not.toHaveBeenCalled();
  });

  it("asks for nothing while the app has the focus, also when the same id comes after it", () => {
    const { gate, effects } = makeGate();
    effects.isFocused.mockReturnValueOnce(true);
    gate.request(request("n1"));
    gate.request(request("n1"));
    expect(effects.notify).not.toHaveBeenCalled();
    expect(effects.badge).not.toHaveBeenCalled();
    expect(effects.requestAttention).not.toHaveBeenCalled();
  });

  it("forgets only the oldest id when it has too many", () => {
    const { gate } = makeGate();
    for (let n = 0; n <= ATTENTION_ID_LIMIT; n++) gate.request(request(`n${n}`));
    expect(gate.request(request("n1"))).toBe(false);
    expect(gate.request(request("n0"))).toBe(true);
  });
});
