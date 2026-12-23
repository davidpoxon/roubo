// The two lint rules on what a Vitest file may reach (docs/testing.md, #1935).
//
// - `level`: a unit test and a DOM test start no process, run no git, watch no
//   file and open no socket. A test that needs one of them is an integration
//   test or a journey, and its name says so. The rule reads what the file
//   imports, and lets a function through that `vi.mock` replaces. With
//   `{ spy: true }`, or with a factory that spreads the original module, the
//   other functions stay real, so the rule judges them.
// - `writes`: no test writes to the repository, or to a path that is spelled out.
//   The rule reads the path that the file gives to a write function of `node:fs`,
//   through the constants that the path is made of. It lets a path through whose
//   start it cannot read, such as the parameter of a function.
//
// Both read the test file only. A call that the code under test makes is not
// seen, so the review asks about it.

const REACHES_OUT = new Set([
  "child_process",
  "cluster",
  "dgram",
  "http",
  "http2",
  "https",
  "net",
  "tls",
  "chokidar",
  "dockerode",
  "express",
  "node-pty",
  "supertest",
  "tree-kill",
  "ws",
]);

// A test may import these to compare them with what the code uses. Only a call
// opens a socket.
const REACHES_OUT_WHEN_CALLED = new Set(["undici"]);

const FS_MODULES = new Set(["fs", "fs/promises"]);
const WATCHES = new Set(["watch", "watchFile"]);

// The positions of the paths that each function writes to.
const WRITES = new Map([
  ...[
    "appendFile",
    "chmod",
    "chown",
    "createWriteStream",
    "lchmod",
    "lchown",
    "lutimes",
    "mkdir",
    "mkdtemp",
    "mkdtempDisposable",
    "rm",
    "rmdir",
    "truncate",
    "unlink",
    "utimes",
    "writeFile",
  ].map((name) => [name, [0]]),
  ...["copyFile", "cp", "link", "symlink"].map((name) => [name, [1]]),
  ["rename", [0, 1]],
]);

const PATH_MODULES = new Set(["path", "path/posix"]);
const KEEPS_START = {
  path: new Set(["join", "resolve", "normalize", "dirname"]),
  url: new Set(["fileURLToPath"]),
  fs: new Set(["realpath", "realpathSync", "mkdtemp", "mkdtempSync"]),
};

const bare = (name) => String(name).replace(/^node:/, "");
const functionName = (name) => name.replace(/Sync$/, "");
const importedName = (specifier) =>
  specifier.type === "ImportSpecifier"
    ? (specifier.imported.name ?? specifier.imported.value)
    : specifier.type === "ImportDefaultSpecifier"
      ? "default"
      : "*";

/** The module of `await import("...")`, or undefined for any other expression. */
function dynamicModule(node) {
  if (node?.type !== "AwaitExpression" || node.argument.type !== "ImportExpression")
    return undefined;
  const { source } = node.argument;
  return source.type === "Literal" ? bare(source.value) : undefined;
}

/**
 * The names of a file that come from some modules, by `import` or by
 * `await import()`. `nameOf` gives the function that a call calls.
 */
function makeImports(modules) {
  const named = new Map();
  const whole = new Set();
  const add = (local, name) => {
    if (["*", "default", "promises"].includes(name)) whole.add(local);
    else named.set(local, name);
  };
  const addPattern = (pattern) => {
    if (pattern.type === "Identifier") whole.add(pattern.name);
    if (pattern.type !== "ObjectPattern") return;
    for (const { type, key, value } of pattern.properties) {
      if (type === "Property" && value.type === "Identifier") add(value.name, key.name);
    }
  };
  return {
    readImport(node) {
      if (!modules.has(bare(node.source.value))) return;
      for (const specifier of node.specifiers) add(specifier.local.name, importedName(specifier));
    },
    readVariable: (node) => modules.has(dynamicModule(node.init)) && addPattern(node.id),
    readAssignment: (node) => modules.has(dynamicModule(node.right)) && addPattern(node.left),
    nameOf({ callee }) {
      if (callee.type === "Identifier") return named.get(callee.name);
      if (callee.type !== "MemberExpression") return undefined;
      let owner = callee.object;
      if (
        owner.type === "MemberExpression" &&
        ["promises", "posix"].includes(owner.property.name)
      ) {
        owner = owner.object;
      }
      return whole.has(owner.name) ? callee.property.name : undefined;
    },
  };
}

/** The names that the factory of a `vi.mock` gives, without what it spreads. */
function factoryNames(factory) {
  let { body } = factory;
  if (body.type === "BlockStatement") {
    body = body.body.find((statement) => statement.type === "ReturnStatement")?.argument;
  }
  if (body?.type !== "ObjectExpression") return [];
  return body.properties.flatMap(({ key }) => (key ? [key.name ?? key.value] : []));
}

const level = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      reach:
        "A unit test and a DOM test do not reach `{{name}}`: they start no process, watch no file and open no socket. Name the file `.int.test.ts` or `.journey.test.ts`, or replace the function with `vi.mock` (docs/testing.md).",
    },
  },
  create(context) {
    const { sourceCode } = context;
    const replaced = new Map(); // module -> the replaced names, or "all"
    const uses = [];
    const files = makeImports(FS_MODULES);
    const clients = makeImports(REACHES_OUT_WHEN_CALLED);

    function readMock({ callee, arguments: [module, second] }) {
      const isMock =
        callee.type === "MemberExpression" &&
        callee.object.name === "vi" &&
        ["mock", "doMock"].includes(callee.property.name);
      if (!isMock || module?.type !== "Literal") return;
      const isFactory = /Function/.test(second?.type ?? "");
      const keepsOriginal =
        second?.type === "ObjectExpression" ||
        (isFactory &&
          (second.params.length > 0 || /\bimportActual\b/.test(sourceCode.getText(second))));
      const names = keepsOriginal ? new Set(isFactory ? factoryNames(second) : []) : "all";
      replaced.set(bare(module.value), names);
    }

    return {
      ImportDeclaration(node) {
        files.readImport(node);
        clients.readImport(node);
        const module = bare(node.source.value);
        if (!REACHES_OUT.has(module) || node.importKind === "type") return;
        const values = node.specifiers.filter(({ importKind }) => importKind !== "type");
        if (node.specifiers.length > 0 && values.length === 0) return;
        uses.push({ node, module, names: values.map(importedName), label: module });
      },
      ImportExpression(node) {
        const module = node.source.type === "Literal" ? bare(node.source.value) : "";
        if (REACHES_OUT.has(module)) uses.push({ node, module, names: ["*"], label: module });
      },
      VariableDeclarator(node) {
        files.readVariable(node);
        clients.readVariable(node);
      },
      AssignmentExpression(node) {
        files.readAssignment(node);
        clients.readAssignment(node);
      },
      CallExpression(node) {
        readMock(node);
        const watch = files.nameOf(node);
        if (WATCHES.has(watch)) {
          uses.push({ node, module: "fs", names: [watch], label: `fs.${watch}` });
        }
        const call = clients.nameOf(node);
        if (call) uses.push({ node, module: "undici", names: [call], label: `undici.${call}` });
      },
      "Program:exit"() {
        for (const { node, module, names, label } of uses) {
          const mocked = replaced.get(module) ?? new Set();
          if (mocked === "all" || (names.length > 0 && names.every((name) => mocked.has(name)))) {
            continue;
          }
          context.report({ node, messageId: "reach", data: { name: label } });
        }
      },
    };
  },
};

const writes = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      outside:
        "This path is not below the temp directory. A test writes only there: make a folder with `mkdtemp` in `os.tmpdir()` (docs/testing.md).",
    },
  },
  create(context) {
    const { sourceCode } = context;
    const files = makeImports(FS_MODULES);
    const paths = makeImports(PATH_MODULES);
    const urls = makeImports(new Set(["url"]));

    /** The value of a name that is set once, or undefined for any other name. */
    function valueOf(identifier) {
      for (let scope = sourceCode.getScope(identifier); scope; scope = scope.upper) {
        const variable = scope.set.get(identifier.name);
        if (variable === undefined) continue;
        const [definition] = variable.defs;
        const isPlain = definition?.type === "Variable" && definition.node.id.type === "Identifier";
        const isSetOnce = variable.references.filter((use) => use.isWrite()).length === 1;
        return isPlain && isSetOnce ? definition.node.init : undefined;
      }
      return undefined;
    }

    /** Whether the path starts in the repository, or with text that spells it out. */
    function startsOutsideTemp(node, seen = new Set()) {
      if (node === null || node === undefined || seen.has(node)) return false;
      seen.add(node);
      const next = (child) => startsOutsideTemp(child, seen);
      switch (node.type) {
        case "Literal":
          return typeof node.value === "string";
        case "TemplateLiteral":
          return node.quasis[0].value.raw !== "" || next(node.expressions[0]);
        case "Identifier":
          return ["__dirname", "__filename"].includes(node.name) || next(valueOf(node));
        case "AwaitExpression":
          return next(node.argument);
        case "TSAsExpression":
        case "TSNonNullExpression":
          return next(node.expression);
        case "BinaryExpression":
          return next(node.left);
        case "MemberExpression":
          return (
            node.object.type === "MetaProperty" ||
            (["pathname", "href"].includes(node.property.name) && next(node.object))
          );
        case "NewExpression":
          return node.callee.name === "URL" && next(node.arguments[1] ?? node.arguments[0]);
        case "CallExpression": {
          if (node.callee.property?.name === "cwd") return true;
          const keepsStart =
            KEEPS_START.path.has(paths.nameOf(node)) ||
            KEEPS_START.url.has(urls.nameOf(node)) ||
            KEEPS_START.fs.has(files.nameOf(node));
          return keepsStart && next(node.arguments[0]);
        }
        default:
          return false;
      }
    }

    function writtenPaths(node) {
      const name = functionName(files.nameOf(node) ?? "");
      if (name !== "open") return (WRITES.get(name) ?? []).map((at) => node.arguments[at]);
      const flags = node.arguments[1];
      return flags?.type === "Literal" && /[wa+]/.test(String(flags.value))
        ? [node.arguments[0]]
        : [];
    }

    return {
      ImportDeclaration(node) {
        for (const imports of [files, paths, urls]) imports.readImport(node);
      },
      VariableDeclarator(node) {
        for (const imports of [files, paths, urls]) imports.readVariable(node);
      },
      AssignmentExpression: files.readAssignment,
      CallExpression(node) {
        for (const target of writtenPaths(node)) {
          if (startsOutsideTemp(target)) context.report({ node: target, messageId: "outside" });
        }
      },
    };
  },
};

export default { rules: { level, writes } };
