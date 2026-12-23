// The two lint rules on what a Vitest file may reach (docs/testing.md, #1935).
//
// - `level`: a unit test and a DOM test start no process, run no git, watch no
//   file and open no socket. A test that needs one of them is an integration
//   test or a journey, and its name says so. The rule reads what the file
//   imports, and lets a function through that `vi.mock` replaces. With
//   `{ spy: true }`, or with a factory that spreads the original module, the
//   other functions stay real, so the rule judges them. It takes a module as
//   replaced when it cannot read what the factory returns.
// - `writes`: no test writes to the repository, or to a path that is spelled out.
//   The rule reads the path that the file gives to a write function of `node:fs`,
//   through the names that the path is made of. It lets a path through whose
//   start it cannot read, such as the parameter of a function, or a name that is
//   set more than once.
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

// A test may import a function of these to compare it with what the code uses.
// A socket opens only when the test calls it, or makes a client with `new`.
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

/** The expression without a type cast around it. */
function withoutCast(node) {
  return /^TS(As|NonNull|Satisfies)Expression$/.test(node?.type ?? "")
    ? withoutCast(node.expression)
    : node;
}

const isViCall = (node, names) =>
  node.type === "CallExpression" &&
  node.callee.type === "MemberExpression" &&
  node.callee.object.name === "vi" &&
  names.includes(node.callee.property.name);

/** The module that an `import()` or a `vi.importActual()` loads, or undefined. */
function loadedModule(node) {
  let source;
  if (node?.type === "ImportExpression") source = node.source;
  else if (node && isViCall(node, ["importActual"])) source = node.arguments[0];
  return source?.type === "Literal" ? bare(source.value) : undefined;
}

/** The module of `await import("...")`, or undefined for any other expression. */
function dynamicModule(node) {
  const value = withoutCast(node);
  return value?.type === "AwaitExpression" ? loadedModule(withoutCast(value.argument)) : undefined;
}

/**
 * The names of a file that come from some modules, by `import`, `await import()`
 * or `await vi.importActual()`. `nameOf` gives the function that a call calls.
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
      return whole.has(owner.name) || modules.has(dynamicModule(owner))
        ? callee.property.name
        : undefined;
    },
  };
}

/** The object that a function returns, through one name, or undefined. */
function returnedObject({ body }) {
  if (body.type !== "BlockStatement") return objectOf(body, []);
  const result = body.body.find(({ type }) => type === "ReturnStatement")?.argument;
  return objectOf(result, body.body);
}

function objectOf(expression, statements) {
  const value = withoutCast(expression);
  if (value?.type === "ObjectExpression") return value;
  if (value?.type !== "Identifier") return undefined;
  const [definition] = statements
    .flatMap(({ declarations = [] }) => declarations)
    .filter(({ id }) => id.name === value.name);
  const init = withoutCast(definition?.init);
  return init?.type === "ObjectExpression" ? init : undefined;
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

    /** The names that the factory replaces, or "all" when it is not readable. */
    function namesOf(factory) {
      const text = sourceCode.getText(factory);
      if (factory.params.length === 0 && !/\bimportActual\b/.test(text)) return "all";
      const object = returnedObject(factory);
      if (object === undefined) return "all";
      const names = object.properties.flatMap(({ key, value }) => {
        const name = key && (key.name ?? key.value);
        // `spawn: actual.spawn` and `spawn: vi.fn(actual.spawn)` stay real.
        const isReal = key && new RegExp(`\\.${name}\\b`).test(sourceCode.getText(value));
        return key && !isReal ? [name] : [];
      });
      return new Set(names);
    }

    function readMock(node) {
      if (!isViCall(node, ["mock", "doMock"])) return;
      const [module, second] = node.arguments;
      if (module?.type !== "Literal") return;
      if (second?.type === "ObjectExpression") replaced.set(bare(module.value), new Set());
      else if (/Function/.test(second?.type ?? ""))
        replaced.set(bare(module.value), namesOf(second));
      else replaced.set(bare(module.value), "all");
    }

    /** The names that a file takes from a module that it loads, or "*". */
    function takenNames(node) {
      let { parent } = node;
      while (/^(Await|TS\w+)Expression$/.test(parent.type)) parent = parent.parent;
      if (parent.type === "MemberExpression") return [parent.property.name];
      if (parent.type !== "VariableDeclarator" || parent.id.type !== "ObjectPattern") return ["*"];
      return parent.id.properties.map(({ key }) => key?.name ?? "*");
    }

    function readLoad(node) {
      const module = loadedModule(node);
      if (!REACHES_OUT.has(module)) return;
      const isActual = node.type === "CallExpression";
      const isInMock = sourceCode
        .getAncestors(node)
        .some((parent) => isViCall(parent, ["mock", "doMock"]));
      if (isInMock) return;
      uses.push({ node, module, names: takenNames(node), label: module, isActual });
    }

    function readClient(node) {
      const call = clients.nameOf(node);
      if (call) uses.push({ node, module: "undici", names: [call], label: `undici.${call}` });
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
      ImportExpression: readLoad,
      NewExpression: readClient,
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
        readLoad(node);
        readClient(node);
      },
      "Program:exit"() {
        for (const { node, module, names, label, isActual } of uses) {
          const mocked = (!isActual && replaced.get(module)) || new Set();
          const isReplaced =
            mocked === "all" || (names.length > 0 && names.every((name) => mocked.has(name)));
          if (!isReplaced) context.report({ node, messageId: "reach", data: { name: label } });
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
        const values = variable.references.filter((use) => use.isWrite());
        return isPlain && values.length === 1 ? values[0].writeExpr : undefined;
      }
      return undefined;
    }

    /** Whether the path starts in the repository, or with text that spells it out. */
    function startsOutsideTemp(expression, seen = new Set()) {
      const node = withoutCast(expression);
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
          if ((node.callee.property?.name ?? node.callee.name) === "cwd") return true;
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
