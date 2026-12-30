export interface AttentionRequest {
  /** The id of the notification. A request without one is never a duplicate. */
  id?: string;
  title: string;
  body: string;
  routeTo?: string;
  /** The terminal session that raised the notification. A click shows it. */
  session?: RouboSessionRef;
}

export interface AttentionEffects {
  /** True while the user looks at the app, which then asks for no attention. */
  isFocused: () => boolean;
  notify: (request: AttentionRequest) => void;
  badge: () => void;
  requestAttention: () => void;
}

/** The ids that the gate remembers. Past this number it forgets the oldest one. */
export const ATTENTION_ID_LIMIT = 1_000;

/**
 * The one place where a notification asks for the attention of the user. Each window
 * gets the same notification from the server and sends it here, so only the first
 * request of an id has an effect. A request that comes while the app has the focus
 * has none, and it uses up its id: the user has seen the notification.
 */
export class AttentionGate {
  readonly #seen = new Set<string>();
  readonly #effects: AttentionEffects;

  constructor(effects: AttentionEffects) {
    this.#effects = effects;
  }

  /** True when the request had its effects. */
  request(request: AttentionRequest): boolean {
    const { id } = request;
    if (id !== undefined) {
      if (this.#seen.has(id)) return false;
      this.#remember(id);
    }
    if (this.#effects.isFocused()) return false;
    this.#effects.notify(request);
    // The page that sends no id sets the badge itself, with `setBadgeCount`.
    if (id === undefined) return true;
    this.#effects.badge();
    this.#effects.requestAttention();
    return true;
  }

  #remember(id: string): void {
    this.#seen.add(id);
    if (this.#seen.size <= ATTENTION_ID_LIMIT) return;
    for (const oldest of this.#seen) {
      this.#seen.delete(oldest);
      return;
    }
  }
}
