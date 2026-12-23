// The lint rule on a fixed sleep in a test (docs/testing.md, #1935).
//
// A sleep is a timer that settles a promise when it fires: `setTimeout` in the
// executor of a `new Promise`, whose callback is the resolver or calls it, or a
// promise of `node:timers/promises`. Two uses of a timer are not a sleep:
//
// - The pause of a poll, which is in a `while`, `do` or `for` loop. A `for...of`
//   loop does not poll, so a timer in it is a sleep.
// - The time limit of something else that settles the promise. The code keeps such
//   a timer in a variable, to clear it.

const TIMER_PROMISES = /^(node:)?timers\/promises$/;
const POLLS = new Set(["WhileStatement", "DoWhileStatement", "ForStatement"]);

function isSetTimeout({ callee }) {
  return (callee.type === "MemberExpression" ? callee.property.name : callee.name) === "setTimeout";
}

const noFixedSleep = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      sleep:
        "This is a fixed sleep: it is too long on a fast machine and too short on a loaded one. Wait on a condition, or use a fake clock (docs/testing.md).",
    },
  },
  create(context) {
    const { sourceCode } = context;

    /** The resolver of the promise whose executor holds the node, outside a poll. */
    function resolverAround(node) {
      let resolver;
      for (const parent of sourceCode.getAncestors(node).reverse()) {
        if (POLLS.has(parent.type)) return undefined;
        if (parent.type === "NewExpression" && parent.callee.name === "Promise") {
          resolver ??= parent.arguments[0]?.params?.[0]?.name;
        }
      }
      return resolver;
    }

    function settles(callback, resolver) {
      if (callback?.type === "Identifier") return callback.name === resolver;
      if (!/Function/.test(callback?.type ?? "")) return false;
      return sourceCode
        .getTokens(callback.body)
        .some(
          (token, at, tokens) =>
            token.type === "Identifier" &&
            token.value === resolver &&
            tokens[at + 1]?.value === "(",
        );
    }

    const report = (node) => context.report({ node, messageId: "sleep" });
    const isTimerPromises = ({ source }) => TIMER_PROMISES.test(String(source.value));

    return {
      ImportDeclaration: (node) => isTimerPromises(node) && report(node),
      ImportExpression: (node) => isTimerPromises(node) && report(node),
      CallExpression(node) {
        if (!isSetTimeout(node) || node.parent.type === "VariableDeclarator") return;
        const resolver = resolverAround(node);
        if (resolver !== undefined && settles(node.arguments[0], resolver)) report(node);
      },
    };
  },
};

export default { rules: { "no-fixed-sleep": noFixedSleep } };
