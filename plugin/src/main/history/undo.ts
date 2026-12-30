import type { OperationInput } from "../registry";

/*
 * Facts about Figma's undo list that the docs leave out, measured in the app:
 * - Changes that were never committed are undone together with the step before them, which may be
 *   the user's own edit.
 * - Some Plugin API calls, such as addComponentProperty, commit in the middle of a request.
 * - Committing nothing adds no step, but committing a change and its reversal adds an empty one.
 * - The list belongs to the file and holds the user's edits too, and a plugin cannot redo.
 *
 * So each successful request is committed, and a hidden number in the file, raised when a request
 * starts and again when it ends, tells `undo` which steps belong to which request.
 */
const MARK_KEY = "undo-mark";

const readMark = () => Number(figma.root.getPluginData(MARK_KEY)) || 0;
const writeMark = (mark: number) => figma.root.setPluginData(MARK_KEY, String(mark));

/** One request, or several that ran at the same time, with the mark before and after it. */
type Step = { toolNames: string[]; before: number; after: number };

/** Our newest steps, oldest first. Emptied when the user edits the file. */
let ours: Step[] = [];

let running = 0;
let current: Step = { toolNames: [], before: 0, after: 0 };

/** Whether Figma may still have to report changes of ours. */
let unreported = false;

const watchedPages = new Set<string>();

const watchCurrentPage = () => {
  const page = figma.currentPage;
  if (watchedPages.has(page.id)) return;
  watchedPages.add(page.id);
  // Figma reports everything since its last report at once, sometimes long after it happened (above
  // all while its window is covered), and our changes look just like the user's. So only a report
  // that cannot contain any of ours is certainly an edit by the user.
  page.on("nodechange", ({ nodeChanges }) => {
    // The user can only edit the page they are on; collaborators have their own undo list.
    if (figma.currentPage.id !== page.id) return;
    if (running > 0 || !nodeChanges.some(({ origin }) => origin === "LOCAL")) return;
    if (unreported) unreported = false;
    else ours = [];
  });
};

const watchForUserEdits = () => {
  try {
    if (watchedPages.size === 0) figma.on("currentpagechange", watchCurrentPage);
    watchCurrentPage();
  } catch {
    // Watching only lets `undo` refuse sooner; without it, the mark still catches a wrong step.
  }
};

/** Runs a write request as one undo step, shared with requests running at the same time. */
export const asUndoStep = async <T>(toolName: string, run: () => T | Promise<T>): Promise<T> => {
  watchForUserEdits();
  if (running === 0) {
    const before = readMark();
    current = { toolNames: [], before, after: before + 2 };
    writeMark(before + 1);
  }
  running += 1;
  try {
    const data = await run();
    current.toolNames.push(toolName);
    return data;
  } finally {
    running -= 1;
    unreported = true;
    if (running === 0 && current.toolNames.length > 0) {
      writeMark(current.after);
      figma.commitUndo();
      ours.push(current);
    } else if (running === 0) {
      // A failed request stays out of the undo list, where it would usually be an empty step.
      // Anything it left behind goes with the next step.
      writeMark(current.before);
    }
  }
};

const MAX_COMMITS_PER_REQUEST = 50;

/** Undoes one of our steps; false if the newest change in the file was not ours after all. */
const takeBack = ({ before, after }: Step) => {
  figma.triggerUndo();
  if (readMark() === after) return false;
  // What is left are commits Figma made in the middle of the same request.
  for (let i = 0; i < MAX_COMMITS_PER_REQUEST && readMark() > before; i++) figma.triggerUndo();
  return readMark() <= before;
};

export const undo = ({ params }: OperationInput<"undo">) => {
  const { steps = 1 } = params;
  if (running > 0) {
    throw new Error("undo: another change is still running; try again when it has finished");
  }
  // Forget steps the user has undone themselves.
  while (ours.length > 0 && ours[ours.length - 1].after !== readMark()) ours.pop();
  if (ours.length === 0) {
    throw new Error(
      "undo: nothing to take back. The newest change in this file was made by the user, or before this plugin was started; they can press Ctrl+Z (Cmd+Z) in Figma."
    );
  }

  const undone: string[] = [];
  for (const step of ours.slice(-steps).reverse()) {
    unreported = true;
    if (!takeBack(step)) {
      ours = [];
      return {
        undone,
        warning:
          "This also took back a change that these tools did not make, probably an edit by the user. Before changing anything else, ask them to press Ctrl+Shift+Z (Cmd+Shift+Z) in Figma if it was theirs.",
      };
    }
    ours.pop();
    undone.push(step.toolNames.join(", "));
  }

  if (undone.length === steps) return { undone };
  return {
    undone,
    note: `Took back ${undone.length} of ${steps}: the change before that was made by the user, or before this plugin was started.`,
  };
};
