import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import ready from "./updates-ready";

// The screen `apply-confirm`: the confirm of an apply that ends work in two benches.

const BENCH_2 = { projectId: "roubo", projectName: "roubo", benchId: 2, benchName: "Bench 2" };
const BENCH_1 = {
  projectId: "roubo-plugins",
  projectName: "roubo-plugins",
  benchId: 1,
  benchName: "Bench 1",
};

export default {
  ...ready,
  dialog: "apply",
  sessions: [
    { ...BENCH_2, sessionId: "1", kind: "agent", label: "fix-port-collision" },
    { ...BENCH_2, sessionId: "2", kind: "terminal", label: "npm run dev" },
    { ...BENCH_1, sessionId: "3", kind: "agent", label: "database-health-probe" },
    { ...BENCH_1, sessionId: "4", kind: "agent", label: "review of the process plugin" },
    { ...BENCH_1, sessionId: "5", kind: "terminal", label: "npm test -- --watch" },
  ],
} satisfies UpdateScreenFixture;
