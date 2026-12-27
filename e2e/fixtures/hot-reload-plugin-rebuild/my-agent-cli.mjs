// The agent CLI that the `my-agent` plugin of the HR-TC-013 journey launches. It
// prints the build of the plugin that launched it, and then waits until the
// journey ends its terminal session.

process.stdout.write(`my-agent runs build ${process.argv[2]}\n`);
setInterval(() => {}, 1000);
