// Three lint rules on a test as a whole (docs/testing.md, #1935).
//
// `asserts`: a test has an assertion: a call of `expect` or `assert`, or of a helper
// that asserts (`expectRow`). The rule of the Vitest plugin reads a name by its first
// letters, so `expected.map(...)` and an assigned `expect.any(String)` pass it (#1906).
//
// `not-class-alone`: a class name says how an element is painted, not what a user
// gets, and it stays right when the element is empty or in the wrong place. A test
// can check a class that carries a state, but it also has an assertion on something
// else: the text, the role, an attribute, or a call. The rule reads the text of each
// assertion. One that names a class is a check of the class, also when it checks
// something else at the same time. A class name that a variable holds counts as
// something else, and so does a helper that asserts (`expect...`, `assert...`,
// `observe...`).
//
// `not-disabled`: a disabled test names the open issue that will enable it, in its
// title or its reason. The rule reads the text of the call, so the `#123` is written
// there and not in a variable. `skipIf` and `runIf` are not disabled tests: such a
// test runs where its condition holds. Playwright has no such form, so a call whose
// first argument is a condition is allowed: `test.skip(condition, "reason")`.

const TEST = /^(it|test)$/;
const SUITE = /^(it|test|describe|suite)$/;
// What can stand between `it` and the title. Each other method of `it` or `test`, such
// as `describe`, `extend`, `step` or `beforeEach`, makes no test.
const MODIFIER = /^(only|skip|todo|fails?|fixme|slow|concurrent|sequential|each|for|skipIf|runIf)$/;
const HELPER = /^(expect|assert|observe)([A-Z0-9]\w*)?$/;
// A method of `expect` that asserts. Each other one is a matcher or a setting.
const ASSERTS = /^(soft|poll|element|unreachable|assert|fail)$/;
const CLASS_NAME = /\bclass(Name|List)\b|\btoHaveClass\b|["'`]class["'`]/;
const DISABLED = /^(skip|todo|fixme|fails?)$/;
const ISSUE = /#\d/;
const TEXT = /^(Literal|TemplateLiteral)$/;

/** The names of a callee: `it`, `skip`, `each` for `it.skip.each(rows)("...", run)`. */
function namesOf(callee) {
  if (callee.type === "CallExpression") return namesOf(callee.callee);
  if (callee.type === "TaggedTemplateExpression") return namesOf(callee.tag);
  if (callee.type === "MemberExpression") {
    return [...namesOf(callee.object), callee.property.name ?? ""];
  }
  return [callee.name ?? ""];
}

const isFunction = ({ type }) => /Function/.test(type);

/**
 * Whether a call asserts: `expect(row)`, `expect(row).not.toBe(1)`, `expect.poll(run)`,
 * `assert.equal(1, 1)` or `expectRow(1)`. `expect.any(String)` does not, and neither
 * does a method of a variable that has the name of a helper (`expectRows.map(run)`).
 */
function isAssertion({ callee }) {
  if (callee.type === "Identifier") return HELPER.test(callee.name);
  if (callee.type !== "MemberExpression") return false;
  if (callee.object.type === "Identifier") {
    const method = callee.property.name ?? "";
    return (
      callee.object.name === "assert" || (callee.object.name === "expect" && ASSERTS.test(method))
    );
  }
  let { object } = callee;
  while (object.type === "MemberExpression") ({ object } = object);
  return object.type === "CallExpression" && isAssertion(object);
}

const holds = (outer, inner) =>
  outer.range[0] <= inner.range[0] && inner.range[1] <= outer.range[1];

/**
 * Read each test with its assertions, one entry for each, `true` when the assertion
 * names a class. `onTest` gets the call of the test and the entries. An assertion
 * outside the function of the test, such as one in the rows of `each`, is not of it.
 */
function readTests(context, onTest) {
  const tests = [];
  return {
    CallExpression(node) {
      const [root, ...modifiers] = namesOf(node.callee);
      const run = node.arguments.find(isFunction);
      if (run && TEST.test(root) && modifiers.every((name) => MODIFIER.test(name))) {
        tests.push({ node, run, checks: [] });
      }
      const test = tests.at(-1);
      if (!test || node.parent.type === "MemberExpression" || !isAssertion(node)) return;
      if (holds(test.run, node)) {
        test.checks.push(CLASS_NAME.test(context.sourceCode.getText(node)));
      }
    },
    "CallExpression:exit"(node) {
      if (tests.at(-1)?.node === node) onTest(node, tests.pop().checks);
    },
  };
}

const asserts = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      none: "This test has no assertion. Call `expect`, `assert`, or a helper named `expect...` or `assert...` with no lower-case letter after the prefix (docs/development.md, Testing).",
    },
  },
  create: (context) =>
    readTests(context, (node, checks) => {
      if (checks.length === 0) context.report({ node: node.callee, messageId: "none" });
    }),
};

const notClassAlone = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      alone:
        "This test checks class names only. Also check what a user gets: the text, the role, an attribute, or a call (docs/testing.md).",
    },
  },
  create: (context) =>
    readTests(context, (node, checks) => {
      if (checks.length > 0 && checks.every(Boolean)) context.report({ node, messageId: "alone" });
    }),
};

const notDisabled = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      disabled:
        "This test is disabled. Correct it or delete it. While it waits for a fix, name the open issue in its title or its reason (docs/testing.md).",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const [root, ...modifiers] = namesOf(node.callee);
        const isDisabled =
          /^x(it|test|describe)$/.test(root) ||
          (SUITE.test(root) && modifiers.some((name) => DISABLED.test(name)));
        // `it.skip.each(rows)` is a part of the call that has the title.
        if (!isDisabled || node.parent.callee === node) return;
        const [first, ...others] = node.arguments;
        const isCondition = first && !TEXT.test(first.type) && !others.some(isFunction);
        if (isCondition && !modifiers.includes("todo")) return;
        const words = node.arguments.filter((argument) => !isFunction(argument));
        if (words.some((word) => ISSUE.test(context.sourceCode.getText(word)))) return;
        context.report({ node: node.callee, messageId: "disabled" });
      },
    };
  },
};

export default {
  rules: { asserts, "not-class-alone": notClassAlone, "not-disabled": notDisabled },
};
