import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import type { IsolationCapabilities } from "@roubo/shared";
import {
  buildEgressSetupScript,
  buildSandboxedSpawn,
  defaultIsolationProbes,
  detectIsolationCapabilities,
  deriveEgressPolicy,
  ensureEgressImage,
  ensureImage,
  removeSandboxContainer,
  sandboxContainerName,
  selectTier,
  DOCKER_CONTAINER_DIR,
  DOCKER_EGRESS_IMAGE,
  DOCKER_IMAGE,
  EGRESS_RERESOLVE_INTERVAL_SECONDS,
  type IsolationProbes,
} from "./plugin-isolation-sandbox.js";
import { makeManifest, makePermissions } from "../../shared/test/plugins.js";
import { progressEnds, pullsAtOnce } from "../test/dockerode.js";

let pullMock = pullsAtOnce;
let followProgressMock = progressEnds;

const manifest = (hosts: string[] = []) =>
  makeManifest({ id: "demo", permissions: makePermissions({ network: { hosts } }) });

// dockerode is lazy-imported inside the docker probe and ensureImage; mock it so
// the probe and image-pull helpers can be exercised without a live daemon.
// inspectMock, pullMock, pingMock, and buildImageMock are reassigned per test.
let pingMock: () => Promise<unknown> = () => Promise.resolve("OK");
let inspectMock: () => Promise<unknown> = () =>
  Promise.reject(Object.assign(new Error("No such image"), { statusCode: 404 }));

let removeContainerMock: (name: string, opts: unknown) => Promise<unknown> = () =>
  Promise.resolve();

let buildImageMock: (
  context: unknown,
  opts: unknown,
  cb: (err: Error | null, stream: { pipe: () => void } | null) => void,
) => void = (_context, _opts, cb) => cb(null, { pipe: () => {} });

vi.mock("dockerode", () => ({
  default: class {
    ping() {
      return pingMock();
    }
    getImage(_name: string) {
      return {
        inspect: () => inspectMock(),
      };
    }
    pull(image: string, cb: (err: Error | null, stream: unknown) => void) {
      return pullMock(image, cb as Parameters<typeof pullMock>[1]);
    }
    buildImage(context: unknown, opts: unknown, cb: (err: Error | null, stream: unknown) => void) {
      return buildImageMock(context, opts, cb as Parameters<typeof buildImageMock>[2]);
    }
    getContainer(name: string) {
      return { remove: (opts: unknown) => removeContainerMock(name, opts) };
    }
    modem = {
      followProgress: (stream: unknown, cb: (err: Error | null) => void) => {
        return followProgressMock(stream, cb);
      },
    };
  },
}));

const allOff: IsolationCapabilities = { vzVm: false, appleContainer: false, docker: false };

describe("plugin-isolation-sandbox: selectTier (highest-first, broker-only floor)", () => {
  it("falls back to broker-only when no runtime is available", () => {
    expect(selectTier(allOff)).toBe("broker-only");
  });

  it("selects docker when only docker is available (FR-018: one rung among several)", () => {
    expect(selectTier({ ...allOff, docker: true })).toBe("docker");
  });

  it("prefers apple-container over docker", () => {
    expect(selectTier({ vzVm: false, appleContainer: true, docker: true })).toBe("apple-container");
  });

  it("prefers vz-vm over all lower rungs (highest-isolation-first)", () => {
    expect(selectTier({ vzVm: true, appleContainer: true, docker: true })).toBe("vz-vm");
  });
});

describe("plugin-isolation-sandbox: detectIsolationCapabilities (NFR-005, never assume)", () => {
  it("reports each runtime independently from its probe", async () => {
    const probes: IsolationProbes = {
      vzVm: () => false,
      appleContainer: () => true,
      docker: () => Promise.resolve(true),
    };
    expect(await detectIsolationCapabilities(probes)).toEqual({
      vzVm: false,
      appleContainer: true,
      docker: true,
    });
  });

  it("treats a throwing or rejecting probe as not-available (degrades one rung)", async () => {
    const probes: IsolationProbes = {
      vzVm: () => {
        throw new Error("vz probe blew up");
      },
      appleContainer: () => Promise.reject(new Error("not reachable")),
      docker: () => true,
    };
    expect(await detectIsolationCapabilities(probes)).toEqual({
      vzVm: false,
      appleContainer: false,
      docker: true,
    });
  });

  it("with all probes false, selectTier resolves to the broker-only floor", async () => {
    const caps = await detectIsolationCapabilities({
      vzVm: () => false,
      appleContainer: () => false,
      docker: () => false,
    });
    expect(selectTier(caps)).toBe("broker-only");
  });
});

describe("plugin-isolation-sandbox: deriveEgressPolicy (CP-TC-094 policy derivation)", () => {
  it("denies all egress when no network hosts are declared", () => {
    expect(deriveEgressPolicy(manifest([]))).toEqual({ mode: "deny-all", allowedHosts: [] });
  });

  it("carries the declared allowlist forward when hosts are declared", () => {
    const policy = deriveEgressPolicy(manifest(["api.example.com", "*.internal"]));
    expect(policy).toEqual({
      mode: "allow-listed",
      allowedHosts: ["api.example.com", "*.internal"],
    });
  });
});

describe("plugin-isolation-sandbox: buildSandboxedSpawn", () => {
  const pluginDir = "/plugins/demo";
  const entryPath = "/plugins/demo/index.js";
  const opts = { pluginDir, entryPath };

  it("returns null for the broker-only floor (host spawns directly, unchanged path)", () => {
    expect(buildSandboxedSpawn(manifest([]), "broker-only", opts)).toBeNull();
  });

  it("wraps a deny-all plugin in `docker run --network none` (CP-TC-094: undeclared egress blocked)", () => {
    const result = buildSandboxedSpawn(manifest([]), "docker", opts);
    expect(result).not.toBeNull();
    expect(result?.command).toBe("docker");
    expect(result?.args.slice(0, 6)).toEqual(["run", "--rm", "-i", "--init", "--network", "none"]);
    expect(result?.egress).toEqual({ mode: "deny-all", allowedHosts: [] });
  });

  it("mounts the plugin directory into the container (bind-mount -v)", () => {
    const result = buildSandboxedSpawn(manifest([]), "docker", opts);
    // The -v arg binds <pluginDir>:<DOCKER_CONTAINER_DIR>:ro.
    expect(result?.args).toContain("-v");
    const vIdx = result?.args.indexOf("-v") ?? -1;
    expect(result?.args[vIdx + 1]).toBe(`${pluginDir}:${DOCKER_CONTAINER_DIR}:ro`);
  });

  it("sets the container working directory to DOCKER_CONTAINER_DIR (-w)", () => {
    const result = buildSandboxedSpawn(manifest([]), "docker", opts);
    expect(result?.args).toContain("-w");
    const wIdx = result?.args.indexOf("-w") ?? -1;
    expect(result?.args[wIdx + 1]).toBe(DOCKER_CONTAINER_DIR);
  });

  it("runs `node <containerEntry>` inside the image, NOT the host execPath (#742)", () => {
    const result = buildSandboxedSpawn(manifest([]), "docker", opts);
    // Image, then node, then the container-relative entry path.
    const imageIdx = result?.args.indexOf(DOCKER_IMAGE) ?? -1;
    expect(imageIdx).toBeGreaterThan(0);
    expect(result?.args[imageIdx + 1]).toBe("node");
    expect(result?.args[imageIdx + 2]).toBe(`${DOCKER_CONTAINER_DIR}/index.js`);
  });

  it("does NOT include the host absolute entry path in the docker args (#742)", () => {
    const result = buildSandboxedSpawn(manifest([]), "docker", opts);
    // The absolute host entry path must never appear in the container command
    // because it does not exist inside the container.
    expect(result?.args).not.toContain(entryPath);
  });

  it("does NOT include a host node binary or Electron execPath in the docker args (#742)", () => {
    // The host process.execPath (which may be the Electron binary) must not
    // appear anywhere in the docker command.
    const hostExecPath = process.execPath;
    const result = buildSandboxedSpawn(manifest([]), "docker", opts);
    expect(result?.args).not.toContain(hostExecPath);
  });

  it("does NOT pass --network none when the plugin declared hosts (allow-listed egress, #744)", () => {
    const result = buildSandboxedSpawn(manifest(["api.example.com"]), "docker", opts);
    expect(result?.args).not.toContain("none");
    expect(result?.egress).toEqual({ mode: "allow-listed", allowedHosts: ["api.example.com"] });
  });

  it("forwards pluginEnv into the docker run command as name-only -e flags (#1377)", () => {
    const result = buildSandboxedSpawn(manifest([]), "docker", {
      ...opts,
      pluginEnv: { ROUBO_PLUGIN_ID: "demo" },
    });
    expect(result?.args).toContain("-e");
    expect(result?.args).toContain("ROUBO_PLUGIN_ID");
    // The value never appears on argv, only the key.
    expect(result?.args).not.toContain("ROUBO_PLUGIN_ID=demo");
    expect(result?.env).toEqual({ ROUBO_PLUGIN_ID: "demo" });
  });

  it("never puts an env VALUE on the docker run argv, only the key (#1377)", () => {
    // No argv element following a `-e` flag may contain `=`: docker resolves
    // the value from its own process env (the returned `env`), not from argv.
    const result = buildSandboxedSpawn(manifest([]), "docker", {
      ...opts,
      pluginEnv: { ROUBO_PLUGIN_ID: "demo", ROUBO_HOST_API_VERSION: "3" },
    });
    const args = result?.args ?? [];
    const envArgs = args.filter((_, i) => args[i - 1] === "-e");
    expect(envArgs).toEqual(["ROUBO_PLUGIN_ID", "ROUBO_HOST_API_VERSION"]);
  });

  it("scopes hostEnv to the docker CLI's own env; it never crosses into the container args (#1377)", () => {
    // hostEnv models what the launching shell holds (e.g. a real credential):
    // it must be reachable in `env` (so the `docker` CLI process can use it)
    // but must never appear anywhere on the container-bound argv.
    const result = buildSandboxedSpawn(manifest([]), "docker", {
      ...opts,
      pluginEnv: { ROUBO_PLUGIN_ID: "demo" },
      hostEnv: { FAKE_HOST_TOKEN: "sekrit-value", PATH: "/usr/bin" },
    });
    expect(result?.args).not.toContain("FAKE_HOST_TOKEN");
    expect(result?.args).not.toContain("sekrit-value");
    expect(result?.args.some((a) => a.includes("sekrit-value"))).toBe(false);
    // hostEnv is still present in the returned env, alongside the container env.
    expect(result?.env).toEqual({
      FAKE_HOST_TOKEN: "sekrit-value",
      PATH: "/usr/bin",
      ROUBO_PLUGIN_ID: "demo",
    });
  });

  it("resolves a nested entry relative to pluginDir for the container path", () => {
    const nestedEntry = "/plugins/demo/dist/index.js";
    const result = buildSandboxedSpawn(manifest([]), "docker", {
      pluginDir,
      entryPath: nestedEntry,
    });
    const imageIdx = result?.args.indexOf(DOCKER_IMAGE) ?? -1;
    // entryRel = "dist/index.js", so container path is DOCKER_CONTAINER_DIR/dist/index.js.
    expect(result?.args[imageIdx + 2]).toBe(`${DOCKER_CONTAINER_DIR}/dist/index.js`);
    // The absolute host path must not appear.
    expect(result?.args).not.toContain(nestedEntry);
  });

  it("runs an init process as PID 1 on both egress paths, so node gets the forwarded SIGTERM (#1501)", () => {
    // Without --init, node is PID 1 in the container and has no default SIGTERM
    // action, so a plugin with no handler of its own waits out the whole
    // shutdown grace on every stop. --init must precede the image, since every
    // argument after the image is the container's own command.
    for (const hosts of [[], ["api.example.com"]]) {
      const args = buildSandboxedSpawn(manifest(hosts), "docker", opts)?.args ?? [];
      const image = hosts.length === 0 ? DOCKER_IMAGE : DOCKER_EGRESS_IMAGE;
      expect(args).toContain("--init");
      expect(args.indexOf("--init")).toBeLessThan(args.indexOf(image));
    }
  });

  it("names the container when the caller supplies a name, and returns it (#1501)", () => {
    for (const hosts of [[], ["api.example.com"]]) {
      const result = buildSandboxedSpawn(manifest(hosts), "docker", {
        ...opts,
        containerName: "roubo-plugin-demo-0a1b2c3d",
      });
      const args = result?.args ?? [];
      const image = hosts.length === 0 ? DOCKER_IMAGE : DOCKER_EGRESS_IMAGE;
      expect(args[args.indexOf("--name") + 1]).toBe("roubo-plugin-demo-0a1b2c3d");
      expect(args.indexOf("--name")).toBeLessThan(args.indexOf(image));
      expect(result?.containerName).toBe("roubo-plugin-demo-0a1b2c3d");
    }
  });

  it("passes no --name when the caller supplies none (#1501)", () => {
    const result = buildSandboxedSpawn(manifest([]), "docker", opts);
    expect(result?.args).not.toContain("--name");
    expect(result?.containerName).toBeUndefined();
  });

  it("degrades vz-vm / apple-container to null (no VM backend ships in this slice)", () => {
    expect(buildSandboxedSpawn(manifest([]), "vz-vm", opts)).toBeNull();
    expect(buildSandboxedSpawn(manifest([]), "apple-container", opts)).toBeNull();
  });
});

describe("plugin-isolation-sandbox: ensureImage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    pingMock = () => Promise.resolve("OK");
    inspectMock = () =>
      Promise.reject(Object.assign(new Error("No such image"), { statusCode: 404 }));
    pullMock = pullsAtOnce;
    followProgressMock = progressEnds;
  });

  it("skips the pull when the image is already present locally", async () => {
    // inspect resolves -> image present -> no pull needed.
    inspectMock = () => Promise.resolve({ Id: "sha256:abc" });
    const pullSpy = vi.fn();
    pullMock = (_image, cb) => {
      pullSpy();
      cb(null, { pipe: () => {} });
    };
    await expect(ensureImage(DOCKER_IMAGE)).resolves.toBeUndefined();
    expect(pullSpy).not.toHaveBeenCalled();
  });

  it("pulls the image when it is absent from the local store", async () => {
    // inspect rejects (image absent) -> triggers pull.
    inspectMock = () =>
      Promise.reject(Object.assign(new Error("No such image"), { statusCode: 404 }));
    const pulledImages: string[] = [];
    pullMock = (image, cb) => {
      pulledImages.push(image);
      cb(null, { pipe: () => {} });
    };
    followProgressMock = progressEnds;
    await expect(ensureImage(DOCKER_IMAGE)).resolves.toBeUndefined();
    expect(pulledImages).toContain(DOCKER_IMAGE);
  });

  it("rejects when the pull stream errors", async () => {
    inspectMock = () =>
      Promise.reject(Object.assign(new Error("No such image"), { statusCode: 404 }));
    pullMock = pullsAtOnce;
    followProgressMock = (_stream, cb) => cb(new Error("registry unreachable"));
    await expect(ensureImage(DOCKER_IMAGE)).rejects.toThrow("registry unreachable");
  });

  it("rejects when docker.pull itself errors", async () => {
    inspectMock = () =>
      Promise.reject(Object.assign(new Error("No such image"), { statusCode: 404 }));
    pullMock = (_image, cb) => cb(new Error("pull failed"), null);
    await expect(ensureImage(DOCKER_IMAGE)).rejects.toThrow("pull failed");
  });
});

/** A folder with a shell script for each tool, to use as the PATH. */
function standIns(tools: Record<string, string>): string {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-egress-"));
  for (const [tool, body] of Object.entries(tools)) {
    fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  }
  return bin;
}

describe("plugin-isolation-sandbox: buildEgressSetupScript (#744, #747)", () => {
  it("creates the ROUBO_EGRESS chain once (tolerates already-exists via || true)", () => {
    const script = buildEgressSetupScript(["api.example.com"]);
    expect(script).toContain("iptables -N ROUBO_EGRESS");
  });

  it("adds a single delegating OUTPUT jump to ROUBO_EGRESS after base rules", () => {
    const script = buildEgressSetupScript(["api.example.com"]);
    expect(script).toContain("iptables -A OUTPUT -j ROUBO_EGRESS");
    // The jump must come after the conntrack ESTABLISHED rule.
    const conntrackIdx = script.indexOf("ESTABLISHED,RELATED");
    const jumpIdx = script.indexOf("iptables -A OUTPUT -j ROUBO_EGRESS");
    expect(jumpIdx).toBeGreaterThan(conntrackIdx);
  });

  it("produces iptables rules for each declared host", () => {
    const script = buildEgressSetupScript(["api.example.com", "cdn.example.com"]);
    expect(script).toContain("api.example.com");
    expect(script).toContain("cdn.example.com");
    expect(script).toContain("iptables -P OUTPUT DROP");
    expect(script).toContain("iptables -A OUTPUT -o lo -j ACCEPT");
    expect(script).toContain("--dport 53");
  });

  it("allows loopback and DNS even with an empty host list", () => {
    const script = buildEgressSetupScript([]);
    expect(script).toContain("iptables -A OUTPUT -o lo -j ACCEPT");
    expect(script).toContain("--dport 53");
    // No getent calls when the host list is empty.
    expect(script).not.toContain("getent");
  });

  it("routes per-host ACCEPT rules through ROUBO_EGRESS (not directly to OUTPUT)", () => {
    const script = buildEgressSetupScript(["metrics.internal"]);
    expect(script).toContain('getent ahosts "metrics.internal"');
    // Rules target the managed chain, not OUTPUT directly.
    expect(script).toContain('roubo_allow "$ip" -A ROUBO_EGRESS -j ACCEPT');
    expect(script).not.toContain('roubo_allow "$ip" -A OUTPUT');
  });

  it("defines roubo_reresolve that flushes ROUBO_EGRESS before re-adding rules (#747 AC-2)", () => {
    const script = buildEgressSetupScript(["api.example.com"]);
    expect(script).toContain("roubo_reresolve()");
    // The function must flush the chain first so stale IPs are not accumulated.
    const funcStart = script.indexOf("roubo_reresolve()");
    const flushIdx = script.indexOf("iptables -F ROUBO_EGRESS", funcStart);
    expect(flushIdx).toBeGreaterThan(funcStart);
    // The flush must appear before the host getent block inside the function.
    const getentIdx = script.indexOf('getent ahosts "api.example.com"', funcStart);
    expect(getentIdx).toBeGreaterThan(flushIdx);
  });

  it("calls roubo_reresolve once for the initial populate", () => {
    const script = buildEgressSetupScript(["api.example.com"]);
    // The function definition and a bare call to it must both be present.
    expect(script).toContain("roubo_reresolve()");
    // After the function definition there must be a standalone invocation.
    const defEnd = script.indexOf("roubo_reresolve()") + "roubo_reresolve()".length;
    const callIdx = script.indexOf("roubo_reresolve", defEnd);
    expect(callIdx).toBeGreaterThan(defEnd);
  });

  it("backgrounds a periodic re-resolution loop that uses sleep and & (#747 AC-1)", () => {
    const script = buildEgressSetupScript(["api.example.com"]);
    // The loop must be present: while, sleep with the configured interval, and
    // the roubo_reresolve call backgrounded with &.
    expect(script).toContain("while true");
    expect(script).toContain(`sleep ${EGRESS_RERESOLVE_INTERVAL_SECONDS}`);
    expect(script).toContain("roubo_reresolve");
    // The block must be backgrounded so the script falls through to exec node.
    expect(script).toContain("} &");
  });

  it("EGRESS_RERESOLVE_INTERVAL_SECONDS is exported and a positive integer", () => {
    expect(EGRESS_RERESOLVE_INTERVAL_SECONDS).toBeGreaterThan(0);
    expect(Number.isInteger(EGRESS_RERESOLVE_INTERVAL_SECONDS)).toBe(true);
  });

  it("produces a script that ends with the conntrack ESTABLISHED rule before host blocks", () => {
    const script = buildEgressSetupScript(["x.com"]);
    const conntrackIdx = script.indexOf("ESTABLISHED,RELATED");
    const getentIdx = script.indexOf('getent ahosts "x.com"');
    expect(conntrackIdx).toBeGreaterThanOrEqual(0);
    expect(getentIdx).toBeGreaterThan(conntrackIdx);
  });

  it("drops host values containing shell metacharacters (no injection into the sh -c script)", () => {
    // The manifest schema constrains hosts only to z.string(), so a crafted
    // value must never reach the in-container shell unquoted or unfiltered.
    const malicious = "api.example.com; iptables -F OUTPUT";
    const script = buildEgressSetupScript([malicious, "safe.example.com"]);
    // The injected command fragment never appears: the whole entry is dropped.
    expect(script).not.toContain("api.example.com");
    expect(script).not.toContain(malicious);
    // The safe host is still admitted, quoted.
    expect(script).toContain('getent ahosts "safe.example.com"');
    // The default-DROP policy is still installed regardless.
    expect(script).toContain("iptables -P OUTPUT DROP");
  });

  describe("run with stand-ins for the tools of the container", () => {
    const TOOLS = {
      iptables: 'echo "v4 $*" >> "$LOG"',
      ip6tables: 'echo "v6 $*" >> "$LOG"',
      getent: 'printf "192.0.2.7 STREAM x\\n192.0.2.7 DGRAM\\n2001:db8::7 STREAM\\n"',
      awk: 'case "$*" in *resolv.conf) echo 192.0.2.53;; *) exec /usr/bin/awk "$@";; esac',
    };
    let bin: string;
    let rules: string[];

    beforeAll(() => {
      bin = standIns(TOOLS);
      const log = path.join(bin, "log");
      spawnSync("/bin/sh", ["-c", `${buildEgressSetupScript(["api.example.com"])}\nkill $!`], {
        env: { PATH: `${bin}:/usr/bin:/bin`, LOG: log },
        stdio: "ignore",
      });
      rules = fs.readFileSync(log, "utf-8").trim().split("\n");
    });

    afterAll(() => fs.rmSync(bin, { recursive: true, force: true }));

    it("blocks all other traffic of IPv4 and of IPv6", () => {
      expect(rules).toEqual(expect.arrayContaining(["v4 -P OUTPUT DROP", "v6 -P OUTPUT DROP"]));
    });

    it("lets the kernel find its neighbours of IPv6, without which it reaches no address", () => {
      expect(rules.filter((rule) => rule.includes("icmp"))).toEqual([
        "v6 -A OUTPUT -p ipv6-icmp --icmpv6-type neighbour-solicitation -j ACCEPT",
        "v6 -A OUTPUT -p ipv6-icmp --icmpv6-type neighbour-advertisement -j ACCEPT",
      ]);
    });

    it("lets each address of a declared host through, one time and by its IP version", () => {
      expect(rules.filter((rule) => rule.includes("-A ROUBO_EGRESS"))).toEqual([
        "v4 -A ROUBO_EGRESS -j ACCEPT -d 192.0.2.7",
        "v6 -A ROUBO_EGRESS -j ACCEPT -d 2001:db8::7",
      ]);
    });

    it("lets DNS through to the nameserver of the container only", () => {
      expect(rules.filter((rule) => rule.includes("--dport 53"))).toEqual([
        "v4 -A OUTPUT -p udp --dport 53 -j ACCEPT -d 192.0.2.53",
        "v4 -A OUTPUT -p tcp --dport 53 -j ACCEPT -d 192.0.2.53",
      ]);
    });
  });

  it("admits wildcard hosts (they pass the pattern but resolve to no rule)", () => {
    const script = buildEgressSetupScript(["*.example.com"]);
    expect(script).toContain('getent ahosts "*.example.com"');
  });
});

describe("plugin-isolation-sandbox: buildSandboxedSpawn allow-listed egress (#744)", () => {
  const pluginDir = "/plugins/demo";
  const entryPath = "/plugins/demo/index.js";
  const opts = { pluginDir, entryPath };

  it("uses the egress image (not the base image) for allow-listed spawn", () => {
    const result = buildSandboxedSpawn(manifest(["api.example.com"]), "docker", opts);
    expect(result).not.toBeNull();
    expect(result?.args).toContain(DOCKER_EGRESS_IMAGE);
    expect(result?.args).not.toContain(DOCKER_IMAGE);
  });

  it("adds --cap-add NET_ADMIN for allow-listed egress", () => {
    const result = buildSandboxedSpawn(manifest(["api.example.com"]), "docker", opts);
    const capAddIdx = result?.args.indexOf("--cap-add") ?? -1;
    expect(capAddIdx).toBeGreaterThan(0);
    expect(result?.args[capAddIdx + 1]).toBe("NET_ADMIN");
  });

  it("passes ROUBO_ALLOWED_HOSTS name-only, with the declared hosts comma-separated in env (#1377)", () => {
    const result = buildSandboxedSpawn(
      manifest(["api.example.com", "cdn.example.com"]),
      "docker",
      opts,
    );
    expect(result?.args).toContain("-e");
    expect(result?.args).toContain("ROUBO_ALLOWED_HOSTS");
    // The value never appears on argv, only the key.
    expect(result?.args).not.toContain("ROUBO_ALLOWED_HOSTS=api.example.com,cdn.example.com");
    expect(result?.env.ROUBO_ALLOWED_HOSTS).toBe("api.example.com,cdn.example.com");
  });

  it("wraps the node invocation in sh -c with the egress setup script", () => {
    const result = buildSandboxedSpawn(manifest(["api.example.com"]), "docker", opts);
    const imageIdx = result?.args.indexOf(DOCKER_EGRESS_IMAGE) ?? -1;
    expect(imageIdx).toBeGreaterThan(0);
    expect(result?.args[imageIdx + 1]).toBe("sh");
    expect(result?.args[imageIdx + 2]).toBe("-c");
    const shellCmd = result?.args[imageIdx + 3] ?? "";
    // The shell command must reference the declared host.
    expect(shellCmd).toContain("api.example.com");
    // The shell command execs node on the entry via a quoted env var so a
    // crafted manifest entry cannot inject into the sh -c script.
    expect(shellCmd).toMatch(/ node "\$ROUBO_PLUGIN_ENTRY"$/);
    // The entry path is passed as a name-only -e flag; docker resolves the
    // value (asserted via env) from its own process env, never argv (#1377).
    expect(result?.args).toContain("ROUBO_PLUGIN_ENTRY");
    expect(result?.args).not.toContain(`ROUBO_PLUGIN_ENTRY=${DOCKER_CONTAINER_DIR}/index.js`);
    expect(result?.env.ROUBO_PLUGIN_ENTRY).toBe(`${DOCKER_CONTAINER_DIR}/index.js`);
    // iptables default-DROP policy must be present.
    expect(shellCmd).toContain("iptables -P OUTPUT DROP");
  });

  it("does NOT interpolate the entry path into the sh -c string (no entry injection)", () => {
    // A crafted manifest entry with shell metacharacters must not break out of
    // the sh -c script; it is carried as a literal env value (resolved by
    // docker, never on argv) and referenced as a quoted shell variable.
    const malicious = "index.js; iptables -F OUTPUT";
    const result = buildSandboxedSpawn(manifest(["api.example.com"]), "docker", {
      pluginDir: "/plugins/demo",
      entryPath: `/plugins/demo/${malicious}`,
    });
    const imageIdx = result?.args.indexOf(DOCKER_EGRESS_IMAGE) ?? -1;
    const shellCmd = result?.args[imageIdx + 3] ?? "";
    // The injected fragment never appears in the executed shell string.
    expect(shellCmd).not.toContain("index.js; iptables -F OUTPUT");
    expect(shellCmd).toMatch(/ node "\$ROUBO_PLUGIN_ENTRY"$/);
    // The raw (untrusted) value is confined to the env, never argv.
    expect(result?.args).toContain("ROUBO_PLUGIN_ENTRY");
    expect(result?.args.some((a) => a.includes(malicious))).toBe(false);
    expect(result?.env.ROUBO_PLUGIN_ENTRY).toBe(`${DOCKER_CONTAINER_DIR}/${malicious}`);
  });

  describe("the start of the plugin, run with stand-ins for the tools of the container", () => {
    const AS_USER = (uid: number) =>
      `setpriv --reuid ${uid} --regid ${uid} --clear-groups --inh-caps=-all --bounding-set=-all --no-new-privs`;
    let bin: string;

    beforeAll(() => {
      const TOOLS = {
        stat: 'echo "$OWNER"',
        id: "echo 1000",
        setpriv: 'case "$*" in *"! -type l ( ! -readable "*) echo "$UNREADABLE";; esac',
        cp: 'echo "cp $*"',
        chmod: 'echo "chmod $*"',
        env: 'echo "env $*"',
      };
      bin = standIns(TOOLS);
    });

    afterAll(() => fs.rmSync(bin, { recursive: true, force: true }));

    it.each([
      { folder: "of a user", owner: 501, unreadable: "", uid: 501, dir: DOCKER_CONTAINER_DIR },
      { folder: "of root", owner: 0, unreadable: "", uid: 1000, dir: DOCKER_CONTAINER_DIR },
      {
        folder: "of root that only root can read",
        owner: 0,
        unreadable: DOCKER_CONTAINER_DIR,
        uid: 1000,
        dir: "/tmp/roubo-plugin",
      },
    ])(
      "starts a folder $folder as user $uid with no capability, so it cannot change the filter",
      ({ owner, unreadable, uid, dir }) => {
        const spawned = buildSandboxedSpawn(manifest(["api.example.com"]), "docker", opts);
        const script = spawned?.args.at(-1)?.split("} &\n")[1] ?? "";
        const { stdout } = spawnSync("/bin/sh", ["-c", script], {
          env: {
            PATH: bin,
            OWNER: String(owner),
            UNREADABLE: unreadable,
            ROUBO_PLUGIN_ENTRY: spawned?.env.ROUBO_PLUGIN_ENTRY,
          },
          encoding: "utf-8",
        });

        expect(stdout.trim().split("\n")).toEqual([
          ...(unreadable ? [`cp -R ${unreadable} ${dir}`, `chmod -R a+rX ${dir}`] : []),
          `env -C ${dir} HOME=/tmp ${AS_USER(uid)} node ${dir}/index.js`,
        ]);
      },
    );
  });

  it("does NOT add --network none for allow-listed egress", () => {
    const result = buildSandboxedSpawn(manifest(["api.example.com"]), "docker", opts);
    expect(result?.args).not.toContain("--network");
    expect(result?.args).not.toContain("none");
  });

  it("joins the backgrounded egress loop and exec node with no '&;' sequence (#764)", () => {
    // The egress setup ends with `...} &`. Joining it to `exec node` with `; `
    // produces `} &;`, which is a POSIX sh syntax error (dash, node:24-slim) and
    // crash-looped the container. The generated shellCmd must contain no `&`
    // immediately followed by `;` (allowing for intervening whitespace).
    const result = buildSandboxedSpawn(manifest(["api.example.com"]), "docker", opts);
    const imageIdx = result?.args.indexOf(DOCKER_EGRESS_IMAGE) ?? -1;
    const shellCmd = result?.args[imageIdx + 3] ?? "";
    expect(shellCmd).not.toMatch(/&\s*;/);
    // The setup still backgrounds its loop and still execs node.
    expect(shellCmd).toContain("} &");
    expect(shellCmd).toMatch(/ node "\$ROUBO_PLUGIN_ENTRY"$/);
  });

  it("emits a shellCmd that parses under POSIX sh -n (#764)", async () => {
    // Validate the generated script with the real shell's parser. `sh -n` only
    // parses (no execution), reads the script from stdin, and exits 0 when the
    // syntax is valid. Done deterministically via child_process to catch the
    // `&;` regression at the source. Keeps the test zero-output: stdio is fully
    // captured, nothing is written to the test runner's stdout/stderr.
    const { spawnSync } = await import("node:child_process");
    const result = buildSandboxedSpawn(manifest(["api.example.com"]), "docker", opts);
    const imageIdx = result?.args.indexOf(DOCKER_EGRESS_IMAGE) ?? -1;
    const shellCmd = result?.args[imageIdx + 3] ?? "";
    const check = spawnSync("sh", ["-n"], { input: shellCmd, encoding: "utf8" });
    expect(check.status).toBe(0);
    expect(check.stderr).toBe("");
  });

  it("does NOT add --cap-add NET_ADMIN or ROUBO_ALLOWED_HOSTS for deny-all egress", () => {
    const result = buildSandboxedSpawn(manifest([]), "docker", opts);
    expect(result?.args).not.toContain("NET_ADMIN");
    expect(result?.args).not.toContain("ROUBO_ALLOWED_HOSTS=");
  });

  it("deny-all path: --network none is present and uses the base image (unchanged)", () => {
    const result = buildSandboxedSpawn(manifest([]), "docker", opts);
    expect(result?.args.slice(0, 6)).toEqual(["run", "--rm", "-i", "--init", "--network", "none"]);
    const imageIdx = result?.args.indexOf(DOCKER_IMAGE) ?? -1;
    expect(imageIdx).toBeGreaterThan(0);
    expect(result?.args[imageIdx + 1]).toBe("node");
    expect(result?.args[imageIdx + 2]).toBe(`${DOCKER_CONTAINER_DIR}/index.js`);
    expect(result?.egress).toEqual({ mode: "deny-all", allowedHosts: [] });
  });

  it("broker-only still returns null (unchanged)", () => {
    expect(buildSandboxedSpawn(manifest([]), "broker-only", opts)).toBeNull();
    expect(buildSandboxedSpawn(manifest(["api.example.com"]), "broker-only", opts)).toBeNull();
  });
});

describe("plugin-isolation-sandbox: ensureEgressImage (#744)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    inspectMock = () =>
      Promise.reject(Object.assign(new Error("No such image"), { statusCode: 404 }));
    buildImageMock = (_context, _opts, cb) => cb(null, { pipe: () => {} });
    followProgressMock = progressEnds;
  });

  it("skips the build when the egress image is already present locally", async () => {
    inspectMock = () => Promise.resolve({ Id: "sha256:egress" });
    const buildSpy = vi.fn();
    buildImageMock = (_context, _opts, cb) => {
      buildSpy();
      cb(null, { pipe: () => {} });
    };
    await expect(ensureEgressImage()).resolves.toBeUndefined();
    expect(buildSpy).not.toHaveBeenCalled();
  });

  it("builds the egress image when it is absent from the local store", async () => {
    inspectMock = () =>
      Promise.reject(Object.assign(new Error("No such image"), { statusCode: 404 }));
    const builtTags: string[] = [];
    buildImageMock = (_context, opts, cb) => {
      builtTags.push((opts as { t: string }).t);
      cb(null, { pipe: () => {} });
    };
    followProgressMock = progressEnds;
    await expect(ensureEgressImage()).resolves.toBeUndefined();
    expect(builtTags).toContain(DOCKER_EGRESS_IMAGE);
  });

  it("rejects when the build stream errors", async () => {
    inspectMock = () =>
      Promise.reject(Object.assign(new Error("No such image"), { statusCode: 404 }));
    buildImageMock = (_context, _opts, cb) => cb(null, { pipe: () => {} });
    followProgressMock = (_stream, cb) => cb(new Error("build failed"));
    await expect(ensureEgressImage()).rejects.toThrow("build failed");
  });

  it("rejects when docker.buildImage itself errors", async () => {
    inspectMock = () =>
      Promise.reject(Object.assign(new Error("No such image"), { statusCode: 404 }));
    buildImageMock = (_context, _opts, cb) => cb(new Error("daemon error"), null);
    await expect(ensureEgressImage()).rejects.toThrow("daemon error");
  });
});

describe("plugin-isolation-sandbox: defaultIsolationProbes (#684 real runtime detection)", () => {
  // The docker probe looks the CLI up on PATH. Point PATH at a scratch dir the
  // test controls so the outcome never depends on whether the machine running
  // the suite has Docker installed.
  const prevPath = process.env.PATH;
  let binDir: string;

  const installFakeDockerCli = (): void => {
    const cli = path.join(binDir, "docker");
    fs.writeFileSync(cli, "#!/bin/sh\nexit 0\n");
    fs.chmodSync(cli, 0o755);
  };

  beforeEach(() => {
    binDir = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-probe-bin-"));
    process.env.PATH = binDir;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    pingMock = () => Promise.resolve("OK");
    process.env.PATH = prevPath;
    fs.rmSync(binDir, { recursive: true, force: true });
  });

  it("vzVm is conservatively false (no VM backend ships in this slice)", async () => {
    expect(await defaultIsolationProbes().vzVm()).toBe(false);
  });

  it("docker probe is true when the CLI is on PATH and the daemon ping resolves", async () => {
    installFakeDockerCli();
    pingMock = () => Promise.resolve("OK");
    expect(await defaultIsolationProbes().docker()).toBe(true);
  });

  it("docker probe is false when the daemon answers but the CLI is not on PATH", async () => {
    // A GUI launch can inherit a PATH without the docker CLI while the daemon
    // socket still answers. The rung spawns `docker run`, so it must not be
    // selected: the spawn would fail with ENOENT.
    pingMock = () => Promise.resolve("OK");
    expect(await defaultIsolationProbes().docker()).toBe(false);
  });

  it("docker probe rejects (treated as unavailable) when the daemon ping fails", async () => {
    installFakeDockerCli();
    pingMock = () => Promise.reject(new Error("daemon unreachable"));
    // The probe propagates the rejection; detectIsolationCapabilities swallows
    // it into a false capability (degrade one rung, NFR-005).
    await expect(defaultIsolationProbes().docker()).rejects.toThrow("daemon unreachable");
    const caps = await detectIsolationCapabilities({
      vzVm: () => false,
      appleContainer: () => false,
      docker: defaultIsolationProbes().docker,
    });
    expect(caps.docker).toBe(false);
  });

  it("appleContainer is false off macOS regardless of the container CLI", async () => {
    vi.spyOn(os, "platform").mockReturnValue("linux");
    vi.spyOn(os, "arch").mockReturnValue("arm64");
    expect(await defaultIsolationProbes().appleContainer()).toBe(false);
  });

  it("appleContainer is false on macOS but non-arm64 (Intel) hosts", async () => {
    vi.spyOn(os, "platform").mockReturnValue("darwin");
    vi.spyOn(os, "arch").mockReturnValue("x64");
    expect(await defaultIsolationProbes().appleContainer()).toBe(false);
  });

  it("appleContainer falls through to the PATH check on macOS arm64 (absent CLI -> false)", async () => {
    vi.spyOn(os, "platform").mockReturnValue("darwin");
    vi.spyOn(os, "arch").mockReturnValue("arm64");
    // The `container` CLI is not installed in the test environment, so the PATH
    // lookup resolves false. This exercises the platform+arch guard passing and
    // the executable check returning the conservative answer.
    expect(await defaultIsolationProbes().appleContainer()).toBe(false);
  });
});

describe("plugin-isolation-sandbox: sandboxContainerName (#1501)", () => {
  it("prefixes the plugin id and appends a random 8-hex suffix", () => {
    expect(sandboxContainerName("demo")).toMatch(/^roubo-plugin-demo-[0-9a-f]{8}$/);
  });

  it("gives two calls for the same plugin two names", () => {
    expect(sandboxContainerName("demo")).not.toBe(sandboxContainerName("demo"));
  });

  it("replaces characters a docker container name cannot hold", () => {
    expect(sandboxContainerName("@scope/demo plugin")).toMatch(
      /^roubo-plugin-[a-zA-Z0-9_.-]+-[0-9a-f]{8}$/,
    );
  });
});

describe("plugin-isolation-sandbox: removeSandboxContainer (#1501)", () => {
  afterEach(() => {
    removeContainerMock = () => Promise.resolve();
  });

  it("force-removes the named container", async () => {
    const calls: Array<[string, unknown]> = [];
    removeContainerMock = (name, opts) => {
      calls.push([name, opts]);
      return Promise.resolve();
    };
    await removeSandboxContainer("roubo-plugin-demo-0a1b2c3d");
    expect(calls).toEqual([["roubo-plugin-demo-0a1b2c3d", { force: true }]]);
  });

  it("treats a container that is already gone (404) as removed", async () => {
    removeContainerMock = () =>
      Promise.reject(Object.assign(new Error("No such container"), { statusCode: 404 }));
    await expect(removeSandboxContainer("gone")).resolves.toBeUndefined();
  });

  it("treats a removal already in progress (409) as removed", async () => {
    removeContainerMock = () =>
      Promise.reject(
        Object.assign(new Error("removal of container is already in progress"), {
          statusCode: 409,
        }),
      );
    await expect(removeSandboxContainer("going")).resolves.toBeUndefined();
  });

  it("rejects on any other daemon error", async () => {
    removeContainerMock = () =>
      Promise.reject(Object.assign(new Error("daemon unavailable"), { statusCode: 500 }));
    await expect(removeSandboxContainer("x")).rejects.toThrow("daemon unavailable");
  });
});
