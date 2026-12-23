// Two lint rules on how a client test finds an element (docs/testing.md, #1935).
//
// `role-before-test-id`: a client test finds an element as a user does, by its role
// and name, its label or its text. A test id is for an element that has none of
// these. The rule looks up the element that carries the id in the code of the app,
// and reports a `...ByTestId` query when each such element is a control, a heading
// or an image with a text, or has a `role` or an accessible name. An attribute that
// the element has only under a condition does not count.
//
// It does not see an id that a variable holds, an id that only a mock of a test
// renders, or the element inside a component that takes the id as a prop, unless
// the name of the component says what it is (`Button`, `SetupDialog`).
//
// The queries from before the rule are in `eslint-suppressions.json`, as a count for
// each file. ESLint fails when a count rises, and also when one falls and the file
// still has the old number, so a count only goes down.
//
// `no-container-in-helper`: `testing-library/no-container` refuses a query on the
// `container` of a render and does not follow it into a function. This rule refuses
// to pass it to one, other than `axe` and `expect`.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import tseslint from "typescript-eslint";

const APP = "client/src";
const NOT_APP = /\.test\.tsx?$|\/test\//;
const TEST_ID = /^(data-?)?test-?id$/i;
const NO_ROLE = new Set([undefined, "", "none", "presentation"]);
const CONTROL =
  /^(a|button|h[1-6]|input|nav|select|table|textarea)$|(Button|Checkbox|CheckboxField|CheckboxGroup|Dialog|Input|Link|MenuItem|Modal|Radio|RadioGroup|Select|Switch|TextField)$/;

/** The text of an id, with `*` for each part that is only known at run time. */
function textOf(node) {
  if (node?.type === "JSXExpressionContainer") return textOf(node.expression);
  if (node?.type === "Literal" && typeof node.value === "string") return node.value;
  if (node?.type !== "TemplateLiteral") return undefined;
  return node.quasis.map((quasi) => quasi.value.cooked).join("*");
}

/** Whether an id of a test, or a pattern for ids, can be an id of the app. */
function matches(id, known) {
  if (id instanceof RegExp) return id.test(known.replaceAll("*", "x"));
  if (id === known) return true;
  if (!known.includes("*") || known.startsWith("*") || id.includes("*")) return false;
  const parts = known.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^${parts.join(".+")}$`).test(id);
}

/** The opening tag of each JSX element in a file. */
function openingTags(path) {
  const { ast, visitorKeys } = tseslint.parser.parseForESLint(readFileSync(path, "utf8"), {
    ecmaFeatures: { jsx: true },
  });
  const tags = [];
  const nodes = [ast];
  while (nodes.length > 0) {
    const node = nodes.pop();
    if (!node) continue;
    if (node.type === "JSXOpeningElement") tags.push(node);
    for (const key of visitorKeys[node.type] ?? []) nodes.push(...[node[key]].flat());
  }
  return tags;
}

/** Whether an attribute has a value on every render. */
function isAlwaysSet(value) {
  const node = value?.type === "JSXExpressionContainer" ? value.expression : value;
  return node != null && !/^(Conditional|Logical)Expression$/.test(node.type) && node.value !== "";
}

/** The id of an element of the app, and whether the element has a role or a name. */
function readTag({ name, attributes }) {
  const values = new Map(attributes.map((item) => [item.name?.name, item.value]));
  const names = [...values.keys()].filter((key) => typeof key === "string");
  const tag = (name.property ?? name).name;
  return {
    id: textOf(values.get(names.find((key) => TEST_ID.test(key)))),
    hasRole:
      CONTROL.test(tag) ||
      (tag === "img" && isAlwaysSet(values.get("alt"))) ||
      !NO_ROLE.has(textOf(values.get("role"))) ||
      isAlwaysSet(values.get("aria-label")) ||
      isAlwaysSet(values.get("aria-labelledby")),
  };
}

/** Each element of the app that has a test id. */
function readApp(root) {
  return readdirSync(join(root, APP), { recursive: true })
    .map((file) => join(root, APP, file))
    .filter((path) => path.endsWith(".tsx") && !NOT_APP.test(path))
    .flatMap(openingTags)
    .map(readTag)
    .filter(({ id }) => id !== undefined);
}

let app;

const roleBeforeTestId = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      role: "The element of `{{id}}` has a role or a label. Find it with `getByRole` and its name, or with `getByLabelText` (docs/testing.md).",
    },
  },
  create(context) {
    return {
      CallExpression({ callee, arguments: [argument] }) {
        const query = callee.type === "MemberExpression" ? callee.property : callee;
        if (!/ByTestId$/.test(query.name ?? "")) return;
        const id = argument?.regex ? argument.value : textOf(argument);
        if (id === undefined) return;
        app ??= readApp(context.cwd);
        const elements = app.filter((element) => matches(id, element.id));
        if (elements.length === 0 || elements.some(({ hasRole }) => !hasRole)) return;
        context.report({ node: argument, messageId: "role", data: { id: String(id) } });
      },
    };
  },
};

const isContainer = (node) => (node.property ?? node).name === "container";

const noContainerInHelper = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      container:
        "This passes the container of a render to a helper. Find the element with a query of `screen`, and pass that (docs/testing.md).",
    },
  },
  create(context) {
    return {
      "CallExpression[callee.name!=/^(axe|expect)$/]"(node) {
        for (const argument of node.arguments.filter(isContainer)) {
          context.report({ node: argument, messageId: "container" });
        }
      },
    };
  },
};

export default {
  rules: {
    "no-container-in-helper": noContainerInHelper,
    "role-before-test-id": roleBeforeTestId,
  },
};
