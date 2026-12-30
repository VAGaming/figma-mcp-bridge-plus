import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asUndoStep, undo } from "./undo";

type Listener = (event: { nodeChanges: { origin: string }[] }) => void;

const fakePage = (id: string) => {
  const listeners: Listener[] = [];
  return { id, listeners, on: (_: string, listener: Listener) => listeners.push(listener) };
};

// One file and one plugin run for all tests, as in Figma; each test starts after a user edit.
const pages = [fakePage("1:1"), fakePage("2:2"), fakePage("3:3")];
const pageSwitches: (() => void)[] = [];
let layers: string[] = [];
let mark = "";
let uncommitted = false;
let undoList = [{ layers, mark }];

const draw = (layer: string) => {
  layers.push(layer);
  uncommitted = true;
};

/** Behaves like Figma's undo list, as measured in the real app. */
const figmaFake = {
  editorType: "figma",
  currentPage: pages[0],
  root: {
    getPluginData: () => mark,
    setPluginData: (_: string, value: string) => {
      mark = value;
      uncommitted = true;
    },
  },
  on: (_: string, listener: () => void) => pageSwitches.push(listener),
  // Adds no step when nothing was touched, but does when a change was made and reversed.
  commitUndo: () => {
    if (uncommitted) undoList.push({ layers: [...layers], mark });
    uncommitted = false;
  },
  // Drops changes that were never committed together with the step before them.
  triggerUndo: () => {
    if (undoList.length > 1) undoList.pop();
    const last = undoList[undoList.length - 1];
    layers = [...last.layers];
    mark = last.mark;
    uncommitted = false;
  },
};

/**
 * Figma reports everything that changed since its last report in one go. That can take a while,
 * above all when its window is covered, and nothing in it says who made a change.
 */
const report = (origin = "LOCAL", page = figmaFake.currentPage) =>
  page.listeners.forEach((listener) => listener({ nodeChanges: [{ origin }] }));

const add = async (layer: string, toolName = "create_frame", reported = true) => {
  await asUndoStep(toolName, () => draw(layer));
  if (reported) report();
};

const fail = (leftover?: string) =>
  asUndoStep("create_text", () => {
    if (leftover) draw(leftover);
    throw new Error("no such font");
  }).catch(() => {});

const userAdds = (layer: string, reported = true) => {
  draw(layer);
  figmaFake.commitUndo();
  if (reported) report();
};

const pressCtrlZ = figmaFake.triggerUndo;

const takeBack = (steps?: number) => undo({ nodeIds: [], params: { steps } });

beforeEach(() => {
  Object.assign(globalThis, { figma: figmaFake });
  figmaFake.currentPage = pages[0];
  report();
  userAdds("start");
  layers = [];
  uncommitted = false;
  undoList = [{ layers: [], mark }];
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "figma");
});

describe("undo steps", () => {
  test("a request is one step, even if it pauses halfway", async () => {
    await add("before");
    await asUndoStep("import_html_layers", async () => {
      draw("first");
      await Promise.resolve();
      draw("second");
    });
    pressCtrlZ();
    expect(layers).toEqual(["before"]);
  });

  test("the first request never joins the user's last edit", async () => {
    userAdds("theirs");
    await add("ours");
    pressCtrlZ();
    expect(layers).toEqual(["theirs"]);
  });

  test("a failed request adds no step", async () => {
    await add("ours");
    await fail();
    pressCtrlZ();
    expect(layers).toEqual([]);
  });

  test("requests still work where Figma cannot report changes", async () => {
    const silent = fakePage("9:9");
    silent.on = () => {
      throw new Error("page.on is not a function");
    };
    figmaFake.currentPage = silent;
    await add("ours", "create_sticky");
    expect(takeBack()).toEqual({ undone: ["create_sticky"] });
  });

  test("passes the result and the error of the request on", async () => {
    expect(await asUndoStep("create_frame", async () => ({ nodeId: "1:2" }))).toEqual({
      nodeId: "1:2",
    });
    await expect(
      asUndoStep("create_text", () => {
        throw new Error("no such font");
      })
    ).rejects.toThrow("no such font");
  });
});

describe("undo", () => {
  test("takes back several requests, newest first", async () => {
    await add("a", "create_frame");
    await add("b", "create_text");
    await add("c", "create_shape");
    expect(takeBack(2)).toEqual({ undone: ["create_shape", "create_text"] });
    expect(layers).toEqual(["a"]);
    // Figma reports what the undo itself changed, too.
    report();
    expect(takeBack()).toEqual({ undone: ["create_frame"] });
  });

  test("takes back a whole request even when Figma recorded steps in the middle of it", async () => {
    await add("before");
    await asUndoStep("add_component_property", async () => {
      draw("property");
      figmaFake.commitUndo();
      draw("link");
      figmaFake.commitUndo();
      draw("another link");
    });
    expect(takeBack()).toEqual({ undone: ["add_component_property"] });
    expect(layers).toEqual(["before"]);
  });

  test("takes back requests that ran at the same time as one step", async () => {
    await add("before");
    let finish = () => {};
    const slow = asUndoStep("create_image", async () => {
      draw("placeholder");
      await new Promise<void>((resolve) => (finish = resolve));
      draw("image");
    });
    // One ends while the slow one runs, and only then the next one starts.
    await add("text", "create_text");
    await add("shape", "create_shape");
    finish();
    await slow;
    expect(takeBack()).toEqual({ undone: ["create_text, create_shape, create_image"] });
    expect(layers).toEqual(["before"]);
  });

  test("takes back what a failed request left behind together with the next one", async () => {
    userAdds("theirs");
    await fail("half done");
    await add("retry", "create_text");
    expect(takeBack()).toEqual({ undone: ["create_text"] });
    expect(layers).toEqual(["theirs"]);
  });

  test("is not confused by a failed request before it", async () => {
    await add("ours");
    await fail();
    expect(takeBack()).toEqual({ undone: ["create_frame"] });
    expect(layers).toEqual([]);
  });

  test("skips requests the user already undid", async () => {
    await add("a", "create_frame");
    await add("b", "create_text");
    pressCtrlZ();
    expect(takeBack()).toEqual({ undone: ["create_frame"] });
    expect(layers).toEqual([]);
  });

  test("refuses once the user has edited the file", async () => {
    await add("ours");
    userAdds("theirs");
    expect(() => takeBack()).toThrow("press Ctrl+Z");
    expect(layers).toEqual(["ours", "theirs"]);
  });

  test("stops at the user's edit when asked for more steps", async () => {
    await add("older");
    userAdds("theirs");
    await add("newer");
    expect(takeBack(5)).toMatchObject({
      undone: ["create_frame"],
      note: expect.stringContaining("1 of 5"),
    });
    expect(layers).toEqual(["older", "theirs"]);
  });

  test("does not mistake its own changes for the user's, however late they are reported", async () => {
    await add("a", "create_frame", false);
    await add("b", "create_text", false);
    report();
    await asUndoStep("import_html_layers", async () => {
      draw("c");
      report();
      await Promise.resolve();
      report();
    });
    report();
    expect(takeBack(3)).toEqual({ undone: ["import_html_layers", "create_text", "create_frame"] });
  });

  test("ignores reports about pages the user is not on", async () => {
    await add("elsewhere");
    figmaFake.currentPage = pages[1];
    pageSwitches.forEach((listener) => listener());
    await add("here");
    report("LOCAL", pages[0]);
    expect(takeBack(2)).toEqual({ undone: ["create_frame", "create_frame"] });
  });

  test("ignores collaborators, whose edits are not in this undo list", async () => {
    await add("a");
    report("REMOTE");
    await add("b", "create_text", false);
    report("REMOTE");
    report();
    expect(takeBack(2)).toEqual({ undone: ["create_text", "create_frame"] });
  });

  test("notices edits on a page the user switches to, and watches each page once", async () => {
    await add("ours");
    for (const page of [pages[2], pages[0], pages[2]]) {
      figmaFake.currentPage = page;
      pageSwitches.forEach((listener) => listener());
    }
    expect(pages[2].listeners).toHaveLength(1);
    userAdds("theirs");
    expect(() => takeBack()).toThrow("press Ctrl+Z");
  });

  test("stops and says how to restore an edit it could not tell apart", async () => {
    await add("ours", "create_frame", false);
    userAdds("theirs, in the same report");
    const result = takeBack(2);
    expect(result).toMatchObject({ undone: [], warning: expect.stringContaining("Ctrl+Shift+Z") });
    expect(layers).toEqual(["ours"]);
    expect(() => takeBack()).toThrow("press Ctrl+Z");
  });

  test("waits for a request that is still running", async () => {
    await add("ours");
    let finish = () => {};
    const slow = asUndoStep(
      "create_image",
      () => new Promise<void>((resolve) => (finish = resolve))
    );
    expect(() => takeBack()).toThrow("still running");
    finish();
    await slow;
    expect(layers).toEqual(["ours"]);
  });

  test("gives up instead of looping when Figma has nothing left to undo", async () => {
    await asUndoStep("create_frame", () => {
      draw("a");
      figmaFake.commitUndo();
    });
    undoList = undoList.slice(-2);
    expect(takeBack()).toMatchObject({
      undone: [],
      warning: expect.stringContaining("Ctrl+Shift+Z"),
    });
  });
});
