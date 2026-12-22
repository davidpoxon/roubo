import { afterAll, beforeAll } from "vitest";

// A test that drives a real server with plain awaits cannot put each React
// update inside act(): the page changes while the test waits on the server, so
// an act() warning there depends on timing and says nothing about the test.
// React has a switch for such a test, `IS_REACT_ACT_ENVIRONMENT`, and
// `declareIntegrationTest` turns it off for the file that calls it (#1844).
// Testing Library still wraps its own renders and events in act(), and each
// other call of `console` still fails the test (`console-guard.ts`).
//
// Call it only in a test file that renders the client against a server that
// runs in the test. A component test waits on what the user sees instead
// (docs/development.md).
const env = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean };

export function declareIntegrationTest(): void {
  let before: boolean | undefined;
  // Testing Library turns the switch on in a `beforeAll` of its own, which is
  // registered before this one, so this one decides.
  beforeAll(() => {
    before = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = false;
  });
  afterAll(() => {
    env.IS_REACT_ACT_ENVIRONMENT = before;
  });
}
