"use strict";

// A computer with much work starts a process slowly.
const startMs = Number(process.env.CRASHY_START_MS ?? 0);
if (startMs > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, startMs);
process.stderr.write("crashy: exiting with code 1\n");
process.exit(1);
