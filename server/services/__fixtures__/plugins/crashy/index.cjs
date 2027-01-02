"use strict";

// A computer with much work starts a process slowly.
const startMs = Number(process.env.CRASHY_START_MS ?? 0);
if (startMs > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, startMs);

function crash() {
  process.stderr.write("crashy: exiting with code 1\n");
  process.exit(1);
}

if (process.env.CRASHY_ANSWERS) {
  // Answer the first request of the host, and crash a moment later.
  process.stdin.once("data", (request) => {
    const [, id] = /"id":(\d+)/.exec(request);
    const answer = `{"jsonrpc":"2.0","id":${id},"error":{"code":-32601,"message":"none"}}`;
    process.stdout.write(`Content-Length: ${answer.length}\r\n\r\n${answer}`);
    setTimeout(crash, 50);
  });
} else {
  crash();
}
