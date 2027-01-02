// Reads the public feed as an installed app does, and fails when it is not there or lacks
// the expected version. The self-check job of `feed.yml` runs it after each deploy:
//
//   node scripts/feed/check-feed.mjs
//
// EXPECTED_VERSION  the version that the feed must list. Empty: only read both feeds.
// DEPLOYED_AT       the time of the deploy in ISO 8601. The wait counts from it, so that a
//                   late start of the job does not move the end. Empty: now.
// FEED_URL          another address of the feed, for a run on your machine.
//
// It sends no credential, by design: the check must see what each user sees. It has no
// dependency, so the job needs no install.

const FEED_URL = process.env.FEED_URL || "https://updates.roubo.dev/v1";
// The job must end at most 10 minutes after the deploy (PU-TC-074). The rest is for its last request.
const WAIT_MS = 8 * 60_000;
const INTERVAL_MS = 15_000;
const REQUEST_TIMEOUT_MS = 15_000;

const expected = (process.env.EXPECTED_VERSION ?? "").trim().replace(/^v/, "");
const deployedAt = process.env.DEPLOYED_AT ? Date.parse(process.env.DEPLOYED_AT) : Date.now();
if (Number.isNaN(deployedAt)) {
  console.error(`::error::DEPLOYED_AT is not a time: ${process.env.DEPLOYED_AT}`);
  process.exit(1);
}

async function readFeed(channel) {
  const url = `${FEED_URL}/${channel}.json`;
  const response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url} answers with the status ${response.status}`);
  const feed = await response.json();
  if (feed?.feedFormat !== 1 || feed.channel !== channel || !Array.isArray(feed.builds)) {
    throw new Error(`${url} is not a feed of the channel ${channel} with feedFormat 1`);
  }
  return feed;
}

/** Gives null when the public feed is right, and otherwise what is wrong with it. */
async function findProblem() {
  try {
    const [stable, edge] = await Promise.all([readFeed("stable"), readFeed("edge")]);
    if (!expected) return null;
    const build = edge.builds.find(({ version }) => version === expected);
    if (!build) return `edge.json does not list the version ${expected}`;
    // The version says what the release is. The kind in the feed comes from the pre-release flag,
    // and the feed can hold an old value of it.
    const isStable = build.kind === "stable" || !expected.includes("-");
    if (isStable && !stable.builds.some(({ version }) => version === expected)) {
      return `stable.json does not list the version ${expected}`;
    }
    return null;
  } catch (error) {
    const cause = error.cause ? ` (${error.cause.message})` : "";
    return `${error.message}${cause}`;
  }
}

const subject = expected ? `the version ${expected}` : "both channel feeds";
console.log(`Looking for ${subject} in ${FEED_URL}`);

const deadline = deployedAt + WAIT_MS;
let problem = await findProblem();
while (problem && Date.now() + INTERVAL_MS < deadline) {
  console.log(`${problem}. Next read in ${INTERVAL_MS / 1000} seconds.`);
  await new Promise((resolve) => setTimeout(resolve, INTERVAL_MS));
  problem = await findProblem();
}

if (problem) {
  console.error(`::error::The public feed lacks ${subject}: ${problem}.`);
  process.exitCode = 1;
} else {
  console.log(`The public feed has ${subject}.`);
}
