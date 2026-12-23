// The lint rule on a fixed sleep in a test (docs/testing.md, #1935).
//
// A sleep is a timer that settles a promise when it fires: `setTimeout` in the
// executor of a `new Promise`, whose callback is the resolver or reaches it, also
// through a function of the executor, or a promise of `node:timers/promises`. The
// rule does not follow a resolver of `Promise.withResolvers()`. Two uses of a timer
// are not a sleep:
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

const isFunction = (node) => /Function/.test(node?.type ?? "");

/** Whether the code keeps the timer, to clear it. */
const isKept = ({ parent }) => ["VariableDeclarator", "AssignmentExpression"].includes(parent.type);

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

    /** The function that a name stands for, or undefined. */
    function functionOf(identifier) {
      for (let scope = sourceCode.getScope(identifier); scope; scope = scope.upper) {
        const definition = scope.set.get(identifier.name)?.defs[0];
        if (definition === undefined) continue;
        if (definition.type === "FunctionName") return definition.node;
        return isFunction(definition.node.init) ? definition.node.init : undefined;
      }
      return undefined;
    }

    /** Whether the callback of a timer is the resolver, or reaches it. */
    function settles(callback, resolver, seen = new Set()) {
      const value = /^TS\w+Expression$/.test(callback?.type ?? "") ? callback.expression : callback;
      if (value === undefined || seen.has(value)) return false;
      seen.add(value);
      if (value.type === "Identifier") {
        return value.name === resolver || settles(functionOf(value), resolver, seen);
      }
      if (!isFunction(value)) return false;
      return sourceCode
        .getTokens(value.body)
        .filter((token) => token.type === "Identifier")
        .map((token) => sourceCode.getNodeByRangeIndex(token.range[0]))
        .some((node) => node.type === "Identifier" && settles(node, resolver, seen));
    }

    const report = (node) => context.report({ node, messageId: "sleep" });
    const isTimerPromises = ({ source }) => TIMER_PROMISES.test(String(source.value));

    return {
      ImportDeclaration: (node) => isTimerPromises(node) && report(node),
      ImportExpression: (node) => isTimerPromises(node) && report(node),
      CallExpression(node) {
        if (!isSetTimeout(node) || isKept(node)) return;
        const resolver = resolverAround(node);
        if (resolver !== undefined && settles(node.arguments[0], resolver)) report(node);
      },
    };
  },
};

export default { rules: { "no-fixed-sleep": noFixedSleep } };
