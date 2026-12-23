// BuildConfigGuard (issue #1892). Three build configurations decide what a
// packaged Roubo ships, and a wrong setting in one shows first in a packaged
// build, or on the machine of a user:
//
//   - server/tsup.config.ts: the packaged app ships no server-side
//     node_modules, so a server dependency that the bundle leaves external is
//     an ERR_MODULE_NOT_FOUND at boot (the `tar` regression that crashed
//     v0.2.0-rc.fd62927). node-pty stays external on purpose: it ships as an
//     unpacked .node binary. The two optional bindings of ssh2 stay external
//     too: ssh2 loads them inside try/catch, and the bundle fails on a missing
//     .node file when they are not built (#1471).
//   - plugin-sdk/package.json: a plugin author installs the SDK from the
//     registry, so the package must be publishable and must ship its build
//     (AP-TC-118 S001-O01).
//   - electron/forge.config.ts and electron/build/entitlements.mac.plist: the
//     packaging settings that have no branch on the environment. The signing
//     and notarize settings depend on secrets of the release job, and this
//     guard does not check them. A failed signature or an absent secret does
//     not stop the release build, and no check catches that yet (#1898).
//
// These checks were test files until #1892. Their subject is a configuration,
// and not what the app does, so they run in the `lint` job.
//
// Run with: npm run lint:build-config  (executes via tsx, the repo's TS runner)

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => readFileSync(resolve(repoRoot, rel), "utf8");
const readJson = (rel: string): unknown => JSON.parse(read(rel)) as unknown;

const problems: string[] = [];
function check(ok: boolean, problem: string): void {
  if (!ok) problems.push(problem);
}

// ── server/tsup.config.ts ──

const NATIVE_EXTERNAL = new Set(["node-pty"]);
const SSH2_OPTIONAL_BINDINGS = ["./crypto/build/Release/sshcrypto.node", "cpu-features"];

interface BundleOptions {
  noExternal?: unknown[];
  external?: (string | RegExp)[];
}

const tsupModule = (await import("../server/tsup.config.ts")) as { default: unknown };
const tsupConfig = Array.isArray(tsupModule.default) ? tsupModule.default[0] : tsupModule.default;
if (typeof tsupConfig !== "object" || tsupConfig === null) {
  problems.push("server/tsup.config.ts: the default export is not a static options object.");
} else {
  const options = tsupConfig as BundleOptions;
  const bundled = new Set(options.noExternal ?? []);
  const serverPackage = readJson("server/package.json") as {
    dependencies?: Record<string, string>;
  };
  for (const name of Object.keys(serverPackage.dependencies ?? {})) {
    check(
      bundled.has(name) || NATIVE_EXTERNAL.has(name),
      `server/tsup.config.ts: the server dependency "${name}" is not in noExternal, so the packaged app cannot load it.`,
    );
  }
  for (const specifier of SSH2_OPTIONAL_BINDINGS) {
    check(
      (options.external ?? []).some((pattern) =>
        typeof pattern === "string" ? pattern === specifier : pattern.test(specifier),
      ),
      `server/tsup.config.ts: the optional ssh2 binding "${specifier}" is not external, so the bundle fails when it is not built.`,
    );
  }
}

// ── plugin-sdk/package.json ──

const SDK_PACKAGE = "plugin-sdk/package.json";
const sdk = readJson(SDK_PACKAGE) as {
  name?: string;
  private?: boolean;
  files?: string[];
  exports?: Record<string, unknown>;
  publishConfig?: { access?: string };
};
check(
  sdk.name === "@roubo/plugin-sdk",
  `${SDK_PACKAGE}: the name is "${sdk.name}", not "@roubo/plugin-sdk".`,
);
check(sdk.private !== true, `${SDK_PACKAGE}: the package is private, so it cannot be published.`);
check(
  sdk.publishConfig?.access === "public",
  `${SDK_PACKAGE}: publishConfig.access is "${sdk.publishConfig?.access}", not "public".`,
);
check(
  (sdk.files ?? []).includes("dist"),
  `${SDK_PACKAGE}: files does not hold "dist", so the published package ships no build.`,
);
check(
  JSON.stringify(sdk.exports?.["."]) ===
    JSON.stringify({ types: "./dist/index.d.ts", import: "./dist/index.js" }),
  `${SDK_PACKAGE}: exports["."] is ${JSON.stringify(sdk.exports?.["."])}, not the types and the import entry of dist.`,
);

// ── electron/forge.config.ts ──

interface Maker {
  name: string;
  platforms?: string[];
  config?: { options?: { mimeType?: string[] } };
}
interface ForgeConfig {
  plugins?: { name: string }[];
  makers?: Maker[];
  packagerConfig?: {
    appBundleId?: string;
    extraResource?: string[];
    protocols?: { name: string; schemes: string[] }[];
  };
}

// The config throws when the signing secrets are set in part. This guard reads
// the settings that have no branch on them, so it loads the config without.
delete process.env.CSC_LINK;
delete process.env.CSC_KEY_PASSWORD;
const FORGE = "electron/forge.config.ts";
const forge = ((await import("../electron/forge.config.ts")) as { default: ForgeConfig }).default;
const makers = forge.makers ?? [];
const packager = forge.packagerConfig ?? {};

check(
  (forge.plugins ?? []).some((plugin) => plugin.name === "auto-unpack-natives"),
  `${FORGE}: the auto-unpack-natives plugin is not registered, so the node-pty binary stays inside the asar and cannot load.`,
);
for (const resource of ["./resources/seed", "./resources/plugins"]) {
  check(
    !(packager.extraResource ?? []).includes(resource),
    `${FORGE}: extraResource holds "${resource}". The app ships no first-party plugin artifact (#993).`,
  );
}
const MAKER_PLATFORMS: Record<string, string> = {
  "@electron-forge/maker-dmg": "darwin",
  "@electron-forge/maker-zip": "darwin",
  "@reforged/maker-appimage": "linux",
};
for (const [name, platform] of Object.entries(MAKER_PLATFORMS)) {
  const maker = makers.find((candidate) => candidate.name === name);
  check(
    maker !== undefined && JSON.stringify(maker.platforms) === JSON.stringify([platform]),
    `${FORGE}: the maker ${name} is not registered for ${platform} only.`,
  );
}
check(
  packager.appBundleId === "dev.roubo.desktop",
  `${FORGE}: appBundleId is "${packager.appBundleId}", not "dev.roubo.desktop".`,
);
check(
  (packager.protocols ?? []).some((protocol) => protocol.schemes.includes("roubo")),
  `${FORGE}: the roubo:// scheme is not registered, so deep links and the OAuth return do not reach the app.`,
);
for (const name of ["@electron-forge/maker-deb", "@reforged/maker-appimage"]) {
  const maker = makers.find((candidate) => candidate.name === name);
  check(
    (maker?.config?.options?.mimeType ?? []).includes("x-scheme-handler/roubo"),
    `${FORGE}: the maker ${name} does not register the MIME type x-scheme-handler/roubo, so roubo:// links do not open the app on Linux.`,
  );
}

// ── electron/build/entitlements.mac.plist ──

const ENTITLEMENTS = "electron/build/entitlements.mac.plist";
const plist = read(ENTITLEMENTS);
for (const key of [
  "com.apple.security.cs.allow-jit",
  "com.apple.security.cs.allow-unsigned-executable-memory",
  "com.apple.security.cs.allow-dyld-environment-variables",
]) {
  check(
    plist.includes(`<key>${key}</key>`),
    `${ENTITLEMENTS}: the entitlement ${key} is missing. A signed build needs it to run V8.`,
  );
}

if (problems.length > 0) {
  console.error(
    `Found ${problems.length} problem(s) in the build configuration. ` +
      "Each one ships a broken package. Correct the configuration.\n",
  );
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}

console.log(
  "The server bundle, the SDK package manifest and the packaging settings hold what a packaged Roubo needs.",
);
