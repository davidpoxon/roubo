import fs from "node:fs";
import path from "node:path";

export const LAYOUT_FILENAME = "window-layout.json";
export const LAYOUT_WRITE_DELAY_MS = 500;

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowLayout {
  version: 1;
  windows: Array<{ key: string; bounds: WindowBounds }>;
  /** The split tree of each bench, by `<projectId>:<benchId>`. Only the page reads a tree. */
  splits: Record<string, unknown>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function readBounds(value: unknown): WindowBounds | null {
  if (!isRecord(value)) return null;
  const { x, y, width, height } = value;
  if (![x, y, width, height].every(Number.isFinite)) return null;
  return { x, y, width, height } as WindowBounds;
}

/**
 * The bounds of the windows and the split trees of the benches, in one file of the
 * `userData` folder. The file is read one time, on the first use. A change is in
 * memory at once and in the file after a delay, so a drag of a window is one write.
 */
export class LayoutFileStore {
  readonly #folder: () => string;
  readonly #windows = new Map<string, WindowBounds>();
  readonly #splits = new Map<string, unknown>();
  #timer: ReturnType<typeof setTimeout> | null = null;
  #loaded = false;
  #closed = false;

  /** `folder` is a function, because the app can still move `userData` as it starts. */
  constructor(folder: () => string) {
    this.#folder = folder;
  }

  get(): WindowLayout {
    this.#load();
    return {
      version: 1,
      windows: [...this.#windows].map(([key, bounds]) => ({ key, bounds: { ...bounds } })),
      splits: Object.fromEntries(this.#splits),
    };
  }

  setBounds(key: string, { x, y, width, height }: WindowBounds): void {
    this.#load();
    this.#windows.set(key, { x, y, width, height });
    this.#schedule();
  }

  removeWindow(key: string): void {
    this.#load();
    if (this.#windows.delete(key)) this.#schedule();
  }

  /** Keep the split tree of a bench. `null` and `undefined` remove it. */
  setSplit(benchKey: string, tree: unknown): void {
    this.#load();
    if (tree === null || tree === undefined) this.#splits.delete(benchKey);
    else this.#splits.set(benchKey, tree);
    this.#schedule();
  }

  /**
   * Write no more: the app quits. The windows close as part of the quit, so a write
   * after this would lose the layout that the user had.
   */
  close(): void {
    this.#closed = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }

  #file(): string {
    return path.join(this.#folder(), LAYOUT_FILENAME);
  }

  #load(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    let layout: unknown;
    try {
      layout = JSON.parse(fs.readFileSync(this.#file(), "utf-8"));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        console.warn("[roubo] window layout not read, starting with an empty one:", err);
      }
      return;
    }
    if (!isRecord(layout) || layout.version !== 1) {
      console.warn("[roubo] window layout has an unknown form, starting with an empty one");
      return;
    }
    for (const entry of Array.isArray(layout.windows) ? layout.windows : []) {
      if (!isRecord(entry) || typeof entry.key !== "string") continue;
      const bounds = readBounds(entry.bounds);
      if (bounds) this.#windows.set(entry.key, bounds);
    }
    if (isRecord(layout.splits)) {
      for (const [key, tree] of Object.entries(layout.splits)) this.#splits.set(key, tree);
    }
  }

  #schedule(): void {
    if (this.#closed) return;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#write();
    }, LAYOUT_WRITE_DELAY_MS);
  }

  #write(): void {
    const file = this.#file();
    const temporary = `${file}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(temporary, JSON.stringify(this.get(), null, 2), "utf-8");
      fs.renameSync(temporary, file);
    } catch (err) {
      console.error("[roubo] window layout not written:", err);
    }
  }
}
