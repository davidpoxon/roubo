// The bench workspace of a live delivery test is not a git repository. The
// cross-check of its delivery then cannot read git, and the server logs that
// the refresh failed. Until these tests have a cross-check that works (#1853),
// that one log line is an expected one in the files that call
// `expectCrossCheckWithoutGit`. Each other warning still fails the test.
const REFRESH_FAILED = /^\[delivery-crosscheck\] bench \S+: the \w+ refresh failed:$/;
const WITHOUT_GIT = "git for-each-ref failed in the bench workspace: fatal: not a git repository";

export function expectCrossCheckWithoutGit(): void {
  const warn = console.warn;
  console.warn = (...args: unknown[]) => {
    const [line, cause] = args;
    if (
      typeof line === "string" &&
      REFRESH_FAILED.test(line) &&
      typeof cause === "string" &&
      cause.startsWith(WITHOUT_GIT)
    ) {
      return;
    }
    warn(...args);
  };
}
