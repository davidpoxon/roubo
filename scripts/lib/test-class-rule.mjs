// The lint rule on a test that checks class names only (docs/testing.md, #1935).
//
// A class name says how an element is painted, not what a user gets, and it stays
// right when the element is empty or in the wrong place. A test can check a class
// that carries a state, but it also has an assertion on something else: the text,
// the role, an attribute, or a call.
//
// The rule reads the text of each assertion. So a class name that a variable holds
// counts as something else, and so does a helper that asserts (`expect...`,
// `assert...`, `observe...`).

const TEST = /^(it|test)$/;
const PART_OF_TEST = /^(step|describe|(before|after)(Each|All))$/;
const HELPER = /^(expect|assert|observe)([A-Z0-9]\w*)?$/;
const CLASS_NAME = /\bclass(Name|List)\b|\btoHaveClass\b|["'`]class["'`]/;

/** The name that a call starts with: `it` of `it.each(rows)("...", run)`. */
function rootOf(callee) {
  if (callee.type === "CallExpression") return rootOf(callee.callee);
  if (callee.type === "TaggedTemplateExpression") return rootOf(callee.tag);
  if (callee.type === "MemberExpression") return rootOf(callee.object);
  return callee.name ?? "";
}

const notClassAlone = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      alone:
        "This test checks class names only. Also check what a user gets: the text, the role, an attribute, or a call (docs/testing.md).",
    },
  },
  create(context) {
    const tests = [];
    return {
      CallExpression(node) {
        const hasBody = node.arguments.some(({ type }) => /Function/.test(type));
        const isPart = PART_OF_TEST.test(node.callee.property?.name ?? "");
        if (hasBody && !isPart && TEST.test(rootOf(node.callee))) tests.push({ node, checks: [] });
        const isOuter = node.parent.type !== "MemberExpression";
        if (isOuter && HELPER.test(rootOf(node.callee))) {
          tests.at(-1)?.checks.push(CLASS_NAME.test(context.sourceCode.getText(node)));
        }
      },
      "CallExpression:exit"(node) {
        if (tests.at(-1)?.node !== node) return;
        const { checks } = tests.pop();
        if (checks.length > 0 && checks.every(Boolean))
          context.report({ node, messageId: "alone" });
      },
    };
  },
};

export default { rules: { "not-class-alone": notClassAlone } };
