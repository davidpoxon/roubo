import type { RecoveryBridge, RecoveryState } from "../recovery-window.js";

// The page of the recovery window. It shows the state that the main process gives, and
// decides nothing. It loads no library, so that nothing else can stop it.

declare global {
  interface Window {
    /** From `recovery-preload.cts`. */
    rouboRecovery?: RecoveryBridge;
  }
}

type Content = (string | Node)[];

type Update = NonNullable<RecoveryState["update"]>;

interface Choice {
  label: string;
  run: () => Promise<void>;
  /** The page shows the button, and the user cannot press it yet. */
  isHeld?: boolean;
}

/** What the page shows for one state. The last choice is the primary button. */
interface Screen {
  title: string;
  cause: HTMLElement[];
  /** What Roubo does now for the build that the page offers. */
  status: Content;
  choices: Choice[];
}

/** How often the page reads the state. The app does not tell it about a change. */
export const READ_INTERVAL_MS = 1_000;

const megabytes = (size: number) => `${Math.max(1, Math.round(size / 1_000_000))} MB`;

/** The losses as the update page names them (`lossesText` in `client/src/hooks/useUpdatesState.ts`). */
const lossesText = (drops: string[]) =>
  new Intl.ListFormat("en-GB", { type: "conjunction" }).format(
    drops.map((drop) =>
      drop.replace(/^(The|An?) /, (article) => article.toLowerCase()).replace(/\.$/, ""),
    ),
  );

/** The title of a failure, and what the user can do. */
function failureTexts(
  reason: Extract<Update, { phase: "failed" }>["reason"],
  offered: string | undefined,
): [title: string, fix: string] {
  switch (reason) {
    case "timeout":
    case "unreachable":
      return [
        "Roubo could not reach the update feed",
        "Connect this Mac to a network, then try again.",
      ];
    case "bad-feed":
      return ["Roubo could not read the update feed", "Try again later."];
    case "download-failed":
      return [
        `Roubo could not download ${offered ?? "the build"}`,
        "Check the network of this Mac, then try again.",
      ];
    case "no-build":
      return offered === undefined
        ? ["No build in the update feed reads this state", "Try again later."]
        : [`The update feed does not have ${offered}`, "Roubo cannot install this build."];
  }
}

function screenOf(page: Document, state: RecoveryState, bridge: RecoveryBridge): Screen {
  // Each text goes into the page as text, so nothing in an error can be markup.
  const element = (tag: "p" | "span" | "div", className: string, ...content: Content) => {
    const made = page.createElement(tag);
    if (className) made.className = className;
    made.append(...content);
    return made;
  };
  const paragraph = (...content: Content) => element("p", "", ...content);
  const version = (text: string) => element("span", "mono strong", text);
  const callout = (title: string, body: HTMLElement) => {
    const made = element("div", "callout", element("p", "callout-title", title), body);
    made.setAttribute("role", "alert");
    return made;
  };
  const indicator = (tone: "active" | "preparing", label: string) =>
    element("span", "indicator", element("span", `dot dot-${tone}`), label);
  const { problem, running, offered, blocked, losses, failedReturn, droppedChoice, update } = state;

  const statusOf = (): Content => {
    switch (update?.phase) {
      case "checking":
        return [indicator("preparing", "checking"), "Roubo reads the update feed."];
      case "downloading": {
        const size = ` (${megabytes(update.size)}).`;
        const text = element("span", "", "Roubo downloads ", version(offered ?? ""), size);
        return [indicator("preparing", "downloading"), text];
      }
      case "ready": {
        const text = element("span", "", version(offered ?? ""), " is downloaded.");
        return [indicator("active", "ready"), text];
      }
      default:
        return state.isHeldForLosses && offered !== undefined
          ? [
              element(
                "span",
                "",
                "Roubo downloads nothing yet. Read what the return loses, and then select Return to ",
                version(offered),
                " again.",
              ),
            ]
          : [];
    }
  };
  const failure: HTMLElement[] = [];
  if (droppedChoice !== undefined) {
    failure.push(
      paragraph("You chose ", version(droppedChoice), ", and Roubo did not install it."),
    );
  }
  if (failedReturn !== undefined) {
    const text = ["Roubo stopped before it replaced the app. You run ", version(running), "."];
    failure.push(callout(`The return to ${failedReturn} did not take place`, paragraph(...text)));
  }
  if (update?.phase === "failed") {
    const [title, fix] = failureTexts(update.reason, offered);
    failure.push(callout(title, paragraph(fix)));
  }
  const isChosen = update?.phase === "downloading" || update?.phase === "ready";
  const restart: Choice = {
    label: "Restart to install",
    run: () => bridge.applyNow(),
    isHeld: update?.phase !== "ready",
  };
  const tryAgain: Choice = { label: "Try again", run: () => bridge.tryAgain() };
  const offer = (verb: string): Choice[] =>
    offered === undefined
      ? []
      : [{ label: `${verb} ${offered}`, run: () => bridge.chooseTarget(offered) }];

  switch (problem.kind) {
    case "newer": {
      const cause = [
        paragraph(
          "Your state is from Roubo ",
          version(problem.writtenBy),
          ". This is Roubo ",
          version(running),
          ". Roubo changed nothing.",
        ),
      ];
      // The page names no build while Roubo reads the feed, and when the feed has none.
      const isUnknown =
        update?.phase === "checking" ||
        (update?.phase === "failed" && update.reason === "no-build");
      if (!isUnknown) {
        const text = `Install ${offered ?? problem.writtenBy} to continue with this state.`;
        cause.push(element("p", "secondary", text));
      }
      const choicesOf = (): Choice[] => {
        if (isChosen) return [restart];
        if (update?.phase === "checking") return [];
        return update?.phase === "failed" ? [tryAgain] : offer("Install");
      };
      return {
        title: "This build cannot read your state",
        cause: [...cause, ...failure],
        status: statusOf(),
        choices: choicesOf(),
      };
    }
    case "failed-step": {
      const { step, title, reason, isPutBack } = problem;
      const cause = [
        // Without a title, the failure is not of one step.
        callout(
          title ? `Step ${step} failed: ${title}` : "The update of the state failed",
          paragraph(reason),
        ),
        paragraph(
          isPutBack
            ? "Roubo put your state back as it was."
            : "Roubo could not put your state back. It does that at the next start.",
        ),
        ...failure,
      ];
      return {
        title: "Roubo could not update your state",
        cause,
        status: statusOf(),
        choices: [tryAgain, ...(isChosen ? [restart] : offer("Return to"))],
      };
    }
    case "server":
      return {
        title: "Roubo could not start",
        cause: [
          callout("The server of Roubo did not start", element("p", "mono", problem.message)),
          paragraph(
            problem.isStateChanged
              ? "Roubo updated your state for this build first."
              : "Your state is not changed.",
          ),
          ...(blocked === undefined
            ? []
            : [paragraph("Roubo cannot return to ", version(blocked), " with this state.")]),
          ...(offered === undefined || losses === undefined
            ? []
            : [paragraph("A return to ", version(offered), ` loses ${lossesText(losses)}.`)]),
          ...failure,
        ],
        status: statusOf(),
        choices: isChosen ? [tryAgain, restart] : [...offer("Return to"), tryAgain],
      };
  }
}

/** Show the state of `bridge` in the page, keep it up to date, and connect its buttons. */
export async function openRecoveryPage(page: Document, bridge: RecoveryBridge): Promise<void> {
  const part = (id: string): HTMLElement => {
    const found = page.getElementById(id);
    if (!found) throw new Error(`The page has no element ${id}`);
    return found;
  };
  // The app ends when its only window closes.
  part("quit").addEventListener("click", () => page.defaultView?.close());

  let isRunning = false;
  let shown = "";

  const run = async (choice: Choice): Promise<void> => {
    isRunning = true;
    for (const button of part("choices").querySelectorAll("button")) button.disabled = true;
    try {
      await choice.run();
    } finally {
      isRunning = false;
      // The state can be the same as before, and the buttons are still disabled.
      shown = "";
      await show();
      // The buttons are new, so the focus would be on none of them.
      part("title").focus();
    }
  };

  const show = async (): Promise<void> => {
    const state = await bridge.getState();
    // The same state again changes nothing, so that a button keeps the focus.
    const next = JSON.stringify([state, isRunning]);
    if (!state || next === shown) return;
    shown = next;
    const { title, cause, status, choices } = screenOf(page, state, bridge);
    part("title").textContent = title;
    part("log-file").textContent = state.logFile;
    part("cause").replaceChildren(...cause);
    part("status").replaceChildren(...status);
    const buttons = choices.map((choice, index) => {
      const button = page.createElement("button");
      button.type = "button";
      button.textContent = choice.label;
      button.disabled = isRunning || choice.isHeld === true;
      if (index === choices.length - 1) button.className = "primary";
      button.addEventListener("click", () => void run(choice));
      return button;
    });
    const hadFocus = part("choices").contains(page.activeElement);
    part("choices").replaceChildren(...buttons);
    if (hadFocus) part("title").focus();
  };
  await show();
  page.defaultView?.setInterval(() => void show(), READ_INTERVAL_MS);
}

if (typeof window !== "undefined" && window.rouboRecovery) {
  void openRecoveryPage(document, window.rouboRecovery);
}
