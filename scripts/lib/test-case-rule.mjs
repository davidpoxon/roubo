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
const PART_OF_TEST = /^(step|describe|(before|after)(Each|All))$/;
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
 * Read each test with its assertions, one entry for each, `true` when the assertion
 * names a class. `onTest` gets the call of the test and the entries.
 */
function readTests(context, onTest) {
  const tests = [];
  return {
    CallExpression(node) {
      const [root, method = ""] = namesOf(node.callee);
      const hasBody = node.arguments.some(isFunction);
      if (hasBody && TEST.test(root) && !PART_OF_TEST.test(method)) {
        tests.push({ node, checks: [] });
      }
      const isMatcher =
        node.callee.type === "MemberExpression" &&
        /^expect(\.not)?$/.test(context.sourceCode.getText(node.callee.object)) &&
        !ASSERTS.test(method);
      if (node.parent.type !== "MemberExpression" && HELPER.test(root) && !isMatcher) {
        tests.at(-1)?.checks.push(CLASS_NAME.test(context.sourceCode.getText(node)));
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
