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

interface Choice {
  label: string;
  run: () => Promise<void>;
}

/** What the page shows for one problem. The last choice is the primary button. */
interface Screen {
  title: string;
  cause: HTMLElement[];
  choices: Choice[];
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
  const callout = (title: string, body: HTMLElement) => {
    const made = element("div", "callout", element("p", "callout-title", title), body);
    made.setAttribute("role", "alert");
    return made;
  };
  const { problem, running, offered } = state;
  const tryAgain: Choice = { label: "Try again", run: () => bridge.tryAgain() };
  const offer = (verb: string): Choice[] =>
    offered === undefined
      ? []
      : [{ label: `${verb} ${offered}`, run: () => bridge.chooseTarget(offered) }];

  switch (problem.kind) {
    case "newer": {
      const version = (text: string) => element("span", "mono strong", text);
      return {
        title: "This build cannot read your state",
        cause: [
          paragraph(
            "Your state is from Roubo ",
            version(problem.writtenBy),
            ". This is Roubo ",
            version(running),
            ". Roubo changed nothing.",
          ),
          element("p", "secondary", `Install ${problem.writtenBy} to continue with this state.`),
        ],
        choices: offer("Install"),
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
      ];
      return {
        title: "Roubo could not update your state",
        cause,
        choices: [tryAgain, ...offer("Return to")],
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
        ],
        choices: [...offer("Return to"), tryAgain],
      };
  }
}

/** Show the state of `bridge` in the page, and connect its buttons. */
export async function openRecoveryPage(page: Document, bridge: RecoveryBridge): Promise<void> {
  const part = (id: string): HTMLElement => {
    const found = page.getElementById(id);
    if (!found) throw new Error(`The page has no element ${id}`);
    return found;
  };
  // The app ends when its only window closes.
  part("quit").addEventListener("click", () => page.defaultView?.close());

  const show = async (): Promise<void> => {
    const state = await bridge.getState();
    if (!state) return;
    const { title, cause, choices } = screenOf(page, state, bridge);
    part("title").textContent = title;
    part("log-file").textContent = state.logFile;
    part("cause").replaceChildren(...cause);
    const buttons = choices.map(({ label }, index) => {
      const button = page.createElement("button");
      button.type = "button";
      button.textContent = label;
      if (index === choices.length - 1) button.className = "primary";
      return button;
    });
    buttons.forEach((button, index) =>
      button.addEventListener("click", () => {
        for (const each of buttons) each.disabled = true;
        void choices[index]
          .run()
          .finally(show)
          // The buttons are new, so the focus would be on none of them.
          .then(() => part("title").focus());
      }),
    );
    part("choices").replaceChildren(...buttons);
  };
  await show();
}

if (typeof window !== "undefined" && window.rouboRecovery) {
  void openRecoveryPage(document, window.rouboRecovery);
}
