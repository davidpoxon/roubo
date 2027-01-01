// Makes the signed builds of the harness: the Electron of this repository, with `app.mjs` and
// the present modules of the updater in it.

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { buildSync } from "esbuild";
import ts from "typescript";

/** Not the identifier of Roubo, so that macOS keeps the files of the two apart. */
export const BUNDLE_ID = "dev.roubo.install-harness";
export const APP_NAME = "Harness.app";
export const EXECUTABLE = "Contents/MacOS/harness";

const electronRoot = path.resolve(import.meta.dirname, "../..");
const entitlements = path.join(electronRoot, "build/entitlements.mac.plist");
/** The modules that `app.mjs` imports. The build adds each module that these import. */
const UPDATER_MODULES = ["shutdown", "update-event-log", "update-store", "updater-controller"];

const run = (command, ...args) =>
  execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** The identity to sign with: `wanted`, or the first valid one of the keychains of the user. */
export function findIdentity(wanted) {
  const listed = run("/usr/bin/security", "find-identity", "-v", "-p", "codesigning");
  const identities = [...listed.matchAll(/^\s*\d+\) ([0-9A-F]{40}) "(.*)"$/gm)].map(
    ([, hash, name]) => ({ hash, name }),
  );
  return wanted
    ? identities.find(({ hash, name }) => hash === wanted || name === wanted)
    : identities[0];
}

/**
 * Make a certificate that signs its own identity, in a keychain of its own in `folder`. The
 * keychain does not go into the search list of the user, and `remove` deletes it.
 */
export function makeOtherIdentity(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const file = (name) => path.join(folder, name);
  const keychain = file("other.keychain-db");
  const password = crypto.randomUUID();
  const remove = () => {
    if (fs.existsSync(keychain)) run("/usr/bin/security", "delete-keychain", keychain);
    fs.rmSync(folder, { recursive: true, force: true });
  };
  try {
    fs.writeFileSync(
      file("request.cnf"),
      [
        "[req]",
        "distinguished_name = name",
        "x509_extensions = usage",
        "prompt = no",
        "[name]",
        "CN = Roubo install harness (other identity)",
        "[usage]",
        "keyUsage = critical, digitalSignature",
        "extendedKeyUsage = critical, codeSigning",
      ].join("\n"),
    );
    // The openssl of macOS. A later one writes a PKCS #12 file that `security` cannot read.
    const openssl = (...args) => run("/usr/bin/openssl", ...args);
    openssl(
      ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2"],
      ...["-config", file("request.cnf"), "-keyout", file("key.pem"), "-out", file("cert.pem")],
    );
    openssl(
      ...["pkcs12", "-export", "-inkey", file("key.pem"), "-in", file("cert.pem")],
      ...["-out", file("identity.p12"), "-passout", `pass:${password}`],
    );
    const security = (...args) => run("/usr/bin/security", ...args);
    security("create-keychain", "-p", password, keychain);
    security("unlock-keychain", "-p", password, keychain);
    security(
      ...["import", file("identity.p12"), "-k", keychain, "-P", password],
      ...["-T", "/usr/bin/codesign"],
    );
    // Without this, macOS asks the user if codesign can use the key.
    security(
      ...["set-key-partition-list", "-S", "apple-tool:,apple:", "-s", "-k", password],
      keychain,
    );
    const listed = security("find-identity", "-p", "codesigning", keychain);
    const hash = /[0-9A-F]{40}/.exec(listed)?.[0];
    if (!hash) throw new Error("The keychain of the harness has no identity");
    return { identity: { hash, keychain }, remove };
  } catch (error) {
    remove();
    throw error;
  }
}

/** Compile the modules of the updater, and each module that they import, into `folder`. */
function compileUpdater(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const names = new Set(UPDATER_MODULES);
  // A set also gives the names that the loop adds.
  for (const name of names) {
    const source = fs.readFileSync(path.join(electronRoot, "src", `${name}.ts`), "utf8");
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 },
    });
    fs.writeFileSync(path.join(folder, `${name}.js`), outputText);
    // The output has no import of a type any more.
    for (const { fileName } of ts.preProcessFile(outputText).importedFiles) {
      if (fileName.startsWith("./")) names.add(path.basename(fileName, ".js"));
    }
  }
  // One file with its packages, as `server/tsup.config.ts` makes it for Roubo. The folder of
  // the build stays in the checkout, where `npm run lint` finds the file.
  buildSync({
    entryPoints: [path.join(electronRoot, "../shared/state-runner.ts")],
    outfile: path.join(folder, "state-runner.js"),
    bundle: true,
    format: "esm",
    platform: "node",
    banner: {
      js: '/* eslint-disable */ import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
    },
  });
}

/** Sign each part of the bundle from the inside to the outside, as macOS asks for. */
function sign(bundle, { hash, keychain }) {
  const codesign = (target, ...options) =>
    run(
      "/usr/bin/codesign",
      ...["--force", "--timestamp=none", "--options", "runtime", "--sign", hash],
      ...(keychain ? ["--keychain", keychain] : []),
      ...options,
      target,
    );
  const frameworks = path.join(bundle, "Contents/Frameworks");
  const inFolder = (folder, extension) =>
    fs
      .readdirSync(folder)
      .filter((name) => name.endsWith(extension))
      .map((name) => path.join(folder, name));

  const electron = path.join(frameworks, "Electron Framework.framework/Versions/A");
  for (const library of inFolder(path.join(electron, "Libraries"), ".dylib")) codesign(library);
  for (const program of inFolder(path.join(electron, "Helpers"), "")) codesign(program);
  codesign(path.join(frameworks, "Squirrel.framework/Versions/A/Resources/ShipIt"));
  for (const framework of inFolder(frameworks, ".framework")) codesign(framework);
  for (const helper of inFolder(frameworks, ".app")) {
    codesign(helper, "--entitlements", entitlements);
  }
  codesign(bundle, "--entitlements", entitlements);
}

export function readBundleVersion(bundle) {
  const plist = path.join(bundle, "Contents/Info.plist");
  return run(
    "/usr/bin/plutil",
    ...["-extract", "CFBundleShortVersionString", "raw", "-o", "-", plist],
  ).trim();
}

/** The exit code of codesign for the installed bundle, and what codesign says. */
export function verifySignature(bundle) {
  try {
    run("/usr/bin/codesign", "--verify", "--deep", "--strict", bundle);
    return { code: 0, message: "" };
  } catch (error) {
    return { code: error.status, message: String(error.stderr).trim() };
  }
}

/** Copy a file or a folder. On APFS, the copy takes no space until one of the two changes. */
export function clone(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  run("/bin/cp", "-Rc", from, to);
}

/** Make a signed bundle in `folder`, and give its path. */
export function buildApp(folder, { version, buildDate, stateFormat, identity }) {
  // Electron downloads itself on the first import.
  const executable = createRequire(import.meta.url)("electron");
  const bundle = path.join(folder, APP_NAME);
  clone(path.resolve(executable, "../../.."), bundle);

  const resources = path.join(bundle, "Contents/Resources");
  fs.rmSync(path.join(resources, "default_app.asar"));
  const app = path.join(resources, "app");
  fs.mkdirSync(path.join(app, "resources"), { recursive: true });
  fs.copyFileSync(path.join(import.meta.dirname, "app.mjs"), path.join(app, "app.mjs"));
  const writeJson = (file, value) =>
    fs.writeFileSync(path.join(app, file), JSON.stringify(value, null, 2));
  // The compiled modules have the extension .js.
  writeJson("package.json", { name: "harness", version, type: "module", main: "app.mjs" });
  const build = { recordFormat: 1, version, kind: "draft", buildDate, stateFormat };
  writeJson("resources/roubo-build.json", build);
  compileUpdater(path.join(app, "updater"));

  // An app whose program has the name `Electron` is a development run for Electron. The name
  // of the bundle stays, because Electron finds its helper apps by it.
  fs.renameSync(path.join(bundle, "Contents/MacOS/Electron"), path.join(bundle, EXECUTABLE));
  const plist = path.join(bundle, "Contents/Info.plist");
  const setKey = (key, type, value) => run("/usr/bin/plutil", "-replace", key, type, value, plist);
  run("/usr/bin/plutil", "-remove", "ElectronAsarIntegrity", plist);
  setKey("CFBundleExecutable", "-string", path.basename(EXECUTABLE));
  setKey("CFBundleIdentifier", "-string", BUNDLE_ID);
  setKey("CFBundleDisplayName", "-string", "Roubo install harness");
  setKey("CFBundleShortVersionString", "-string", version);
  setKey("CFBundleVersion", "-string", version);
  // No icon in the Dock.
  setKey("LSUIElement", "-bool", "true");

  sign(bundle, identity);
  const { code, message } = verifySignature(bundle);
  if (code !== 0) throw new Error(`The signature of the build ${version} is not valid: ${message}`);
  return bundle;
}

/** Zip a bundle as a release does, and give the zip with its record for the feed. */
export function zipApp(bundle, { version, buildDate, stateFormat }) {
  const zip = `${bundle}.zip`;
  run("/usr/bin/ditto", "-c", "-k", "--sequesterRsrc", "--keepParent", bundle, zip);
  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(zip)).digest("hex");
  const { size } = fs.statSync(zip);
  return { zip, record: { version, buildDate, stateFormat, size, sha256 } };
}

/** Copy a zip and change the byte in its middle. The record stays the one of the good zip. */
export function changeOneByte({ zip, record }, to) {
  clone(zip, to);
  const file = fs.openSync(to, "r+");
  try {
    const place = Math.floor(record.size / 2);
    const byte = Buffer.alloc(1);
    fs.readSync(file, byte, 0, 1, place);
    byte[0] ^= 0xff;
    fs.writeSync(file, byte, 0, 1, place);
  } finally {
    fs.closeSync(file);
  }
  return { zip: to, record };
}
