// The two lint rules on what a Vitest file may reach (docs/testing.md, #1935).
//
// - `level`: a unit test and a DOM test start no process, run no git, watch no
//   file and open no socket. A test that needs one of them is an integration
//   test or a journey, and its name says so. The rule reads what the file
//   imports. A module that the file replaces with `vi.mock` starts nothing.
// - `writes`: no test writes to the repository. The rule reads the path that the
//   file gives to a write function of `node:fs`, through the constants that the
//   path is made of.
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
  "node-pty",
  "supertest",
  "ws",
]);

const FS_MODULES = new Set(["fs", "fs/promises"]);
const WATCHES = new Set(["watch", "watchFile"]);

// The positions of the paths that each function writes to.
const WRITES = new Map([
  ...[
    "appendFile",
    "chmod",
    "createWriteStream",
    "mkdir",
    "mkdtemp",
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

const bare = (name) => String(name).replace(/^node:/, "");
const functionName = (name) => name.replace(/Sync$/, "");

/** The name of a method call of `vi` that has a module as its argument. */
function viCall(node, names) {
  const { callee } = node;
  return (
    callee.type === "MemberExpression" &&
    callee.object.name === "vi" &&
    names.includes(callee.property.name) &&
    node.arguments[0]?.type === "Literal"
  );
}

/**
 * What a file calls of `node:fs`: the function name for a call of a named
 * import, or of a member of the whole module.
 */
function makeFsCalls() {
  const named = new Map();
  const whole = new Set();
  return {
    read(node) {
      if (!FS_MODULES.has(bare(node.source.value))) return;
      for (const specifier of node.specifiers) {
        if (specifier.type !== "ImportSpecifier") whole.add(specifier.local.name);
        else if (specifier.imported.name === "promises") whole.add(specifier.local.name);
        else named.set(specifier.local.name, specifier.imported.name);
      }
    },
    nameOf({ callee }) {
      if (callee.type === "Identifier") return named.get(callee.name);
      if (callee.type !== "MemberExpression") return undefined;
      const owner =
        callee.object.type === "MemberExpression" && callee.object.property.name === "promises"
          ? callee.object.object
          : callee.object;
      return whole.has(owner.name) ? callee.property.name : undefined;
    },
  };
}

const level = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      reach:
        "A unit test and a DOM test do not reach `{{name}}`: they start no process, watch no file and open no socket. Name the file `.int.test.ts` or `.journey.test.ts`, or replace the module with `vi.mock` (docs/testing.md).",
    },
  },
  create(context) {
    const mocked = new Set();
    const uses = [];
    const fsCalls = makeFsCalls();
    const use = (node, name) => {
      if (REACHES_OUT.has(bare(name))) uses.push({ node, name: bare(name) });
    };
    return {
      ImportDeclaration(node) {
        fsCalls.read(node);
        const types =
          node.importKind === "type" ||
          (node.specifiers.length > 0 &&
            node.specifiers.every((specifier) => specifier.importKind === "type"));
        if (!types) use(node, node.source.value);
      },
      ImportExpression(node) {
        if (node.source.type === "Literal") use(node, node.source.value);
      },
      CallExpression(node) {
        if (viCall(node, ["mock", "doMock"])) mocked.add(bare(node.arguments[0].value));
        const name = fsCalls.nameOf(node);
        if (WATCHES.has(name)) uses.push({ node, name: `fs.${name}` });
      },
      "Program:exit"() {
        for (const { node, name } of uses) {
          const module = name.startsWith("fs.") ? "fs" : name;
          if (!mocked.has(module)) context.report({ node, messageId: "reach", data: { name } });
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
      repository:
        "This path is in the repository. A test writes only below the temp directory: make a folder there with `mkdtemp` (docs/testing.md).",
    },
  },
  create(context) {
    const { sourceCode } = context;
    const fsCalls = makeFsCalls();

    /** The start value of a constant, or undefined for any other name. */
    function valueOf(identifier) {
      for (let scope = sourceCode.getScope(identifier); scope; scope = scope.upper) {
        const variable = scope.set.get(identifier.name);
        if (variable === undefined) continue;
        const [definition] = variable.defs;
        const isPlain = definition?.type === "Variable" && definition.node.id.type === "Identifier";
        return isPlain ? definition.node.init : undefined;
      }
      return undefined;
    }

    /** Whether the path starts in the folder of the run or of the test file. */
    function startsInRepository(node, seen = new Set()) {
      if (node === null || node === undefined || seen.has(node)) return false;
      seen.add(node);
      const next = (child) => startsInRepository(child, seen);
      switch (node.type) {
        case "Literal":
          return typeof node.value === "string" && /^\.{0,2}[^/.]|^\.{1,2}\//.test(node.value);
        case "TemplateLiteral":
          return node.quasis[0].value.raw === ""
            ? next(node.expressions[0])
            : /^\.{0,2}[^/.]|^\.{1,2}\//.test(node.quasis[0].value.raw);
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
          return node.object.type === "MetaProperty";
        case "NewExpression":
          return node.callee.name === "URL" && next(node.arguments[1] ?? node.arguments[0]);
        case "CallExpression": {
          const name = node.callee.property?.name ?? node.callee.name;
          if (name === "cwd") return true;
          const keepsStart =
            /^(join|resolve|normalize|dirname|fileURLToPath|realpath|mkdtemp)(Sync)?$/;
          return keepsStart.test(name ?? "") && next(node.arguments[0]);
        }
        default:
          return false;
      }
    }

    return {
      ImportDeclaration: fsCalls.read,
      CallExpression(node) {
        const name = fsCalls.nameOf(node);
        if (name === undefined) return;
        for (const position of WRITES.get(functionName(name)) ?? []) {
          const target = node.arguments[position];
          if (startsInRepository(target)) context.report({ node: target, messageId: "repository" });
        }
      },
    };
  },
};

export default { rules: { level, writes } };
