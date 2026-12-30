import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendToParentIfProvided } from "../figma/placement";
import { createSvg } from "../imports/svg";
import { booleanOperation, groupNodes, reparentNodes } from "../nodes/hierarchy";
import { setScrollBehavior } from "./scrolling";

/**
 * Layers that follow the rules measured in Figma: an added or moved layer stays fixed or scrolls
 * like the one right under it, and only fixed layers outside the auto layout count, from the top.
 */
class Layer {
  parent: Frame | null = null;
  name: string;
  visible = true;
  stays = false;
  /** Rotated by half a turn, which makes x and y its bottom-right corner. */
  turned = false;
  x = 0;
  width = 390;
  constraints = { horizontal: "MIN", vertical: "MIN" };
  layoutSizingHorizontal = "FIXED";
  layoutSizingVertical = "FIXED";
  private positioning = "AUTO";

  constructor(
    readonly id: string,
    readonly type: string,
    private ownY: number,
    protected ownHeight: number
  ) {
    this.name = id;
    nodes.set(id, this);
  }
  get height(): number {
    return this.ownHeight;
  }
  get inFlow(): boolean {
    return this.parent !== null && this.parent.layoutMode !== "NONE" && this.positioning === "AUTO";
  }
  get y(): number {
    return this.inFlow && this.parent ? this.parent.flowY(this) : this.ownY;
  }
  set y(value: number) {
    this.ownY = value;
  }
  get absoluteBoundingBox(): { x: number; y: number; width: number; height: number } {
    const origin = this.parent?.absoluteBoundingBox ?? { x: 0, y: 0 };
    const { width, height } = this;
    const [left, top] = this.turned ? [this.x - width, this.y - height] : [this.x, this.y];
    return { x: origin.x + left, y: origin.y + top, width, height };
  }
  get layoutPositioning(): string {
    return this.positioning;
  }
  set layoutPositioning(value: string) {
    this.ownY = this.y;
    this.positioning = value;
    if (value === "ABSOLUTE") this.layoutSizingHorizontal = "FIXED";
  }
  remove() {
    this.parent?.children.splice(this.parent.children.indexOf(this), 1);
  }
}

class Frame extends Layer {
  children: Layer[] = [];
  layoutMode = "NONE";
  hugs = false;
  itemSpacing = 10;
  spaceBetween = false;
  boundVariables: Record<string, { id: string }> = {};
  private padding = { paddingTop: 0, paddingBottom: 0 };
  overflowDirection = "NONE";

  // Writing a number unlinks the variable.
  get paddingTop(): number {
    return this.padding.paddingTop;
  }
  set paddingTop(value: number) {
    this.padding.paddingTop = value;
    delete this.boundVariables.paddingTop;
  }
  get paddingBottom(): number {
    return this.padding.paddingBottom;
  }
  set paddingBottom(value: number) {
    this.padding.paddingBottom = value;
    delete this.boundVariables.paddingBottom;
  }
  setBoundVariable(side: string, variable: { id: string }) {
    this.boundVariables[side] = { id: variable.id };
  }

  get numberOfFixedChildren(): number {
    let count = 0;
    for (const layer of [...this.children].reverse()) {
      if (!layer.stays || layer.inFlow) break;
      count++;
    }
    return count;
  }
  set numberOfFixedChildren(count: number) {
    if (count > this.children.length) throw new Error("numberOfFixedChildren is too high");
    this.children.forEach((layer, i) => {
      layer.stays = i >= this.children.length - count;
    });
  }
  /** `index` counts the children as they were before the move. */
  insertChild(index: number, layer: Layer) {
    const from = this.children.indexOf(layer);
    const at = from >= 0 && from < index ? index - 1 : index;
    layer.remove();
    this.children.splice(at, 0, layer);
    layer.parent = this;
    layer.stays = at > 0 && this.children[at - 1].stays;
  }
  appendChild(layer: Layer) {
    this.insertChild(this.children.length, layer);
  }

  private get flow() {
    return this.children.filter((layer) => layer.visible && layer.inFlow);
  }
  private get flowHeight() {
    return this.flow.reduce((sum, layer) => sum + layer.height, 0);
  }
  private get gap() {
    if (!this.spaceBetween) return this.itemSpacing;
    const free = this.ownHeight - this.paddingTop - this.paddingBottom - this.flowHeight;
    return free / Math.max(1, this.flow.length - 1);
  }
  flowY(layer: Layer): number {
    const above = this.flow.slice(0, this.flow.indexOf(layer));
    return above.reduce((y, other) => y + other.height + this.gap, this.paddingTop);
  }
  get height(): number {
    if (!this.hugs) return this.ownHeight;
    const gaps = this.itemSpacing * Math.max(0, this.flow.length - 1);
    return this.paddingTop + this.flowHeight + gaps + this.paddingBottom;
  }
}

let nodes: Map<string, Layer>;
let page: Frame;

const add = (parent: Frame, id: string, y: number, height: number, type = "FRAME") => {
  const layer =
    type === "RECTANGLE" ? new Layer(id, type, y, height) : new Frame(id, type, y, height);
  parent.appendChild(layer);
  layer.stays = false;
  return layer;
};
/** A 390 px wide screen with a header, content and a tab bar, from top to bottom. */
const screen = (id: string, height: number, type = "FRAME", bodyHeight = height - 152) => {
  const frame = new Frame(id, type, 0, height);
  page.appendChild(frame);
  add(frame, `${id} head`, 0, 60);
  add(frame, `${id} body`, 70, bodyHeight);
  add(frame, `${id} bar`, height - 72, 72);
  return frame;
};
const autoLayout = (frame: Frame, options: Partial<Frame> = {}) => {
  Object.assign(frame, { layoutMode: "VERTICAL", ...options });
  for (const layer of frame.children) layer.layoutSizingHorizontal = "FILL";
  return frame;
};
/** Children from the bottom up, with a star on the ones that stay fixed. */
const order = (frame: Frame) =>
  frame.children
    .map((layer, i) => {
      const name = layer.id.replace(`${frame.id} `, "");
      return i >= frame.children.length - frame.numberOfFixedChildren ? `${name}*` : name;
    })
    .join(" ");
const places = (frame: Frame) =>
  Object.fromEntries(
    [frame, ...frame.children].map((layer) => [layer.id, [layer.y, layer.height]])
  );

const scroll = (
  ids: string | string[],
  params: { overflow?: "HORIZONTAL" | "VERTICAL" | "BOTH" | "NONE"; fixed?: boolean }
) => setScrollBehavior({ nodeIds: [ids].flat(), params });

beforeEach(() => {
  nodes = new Map();
  page = new Frame("page", "PAGE", 0, 0);
  Object.assign(globalThis, {
    figma: {
      editorType: "figma",
      getNodeByIdAsync: async (id: string) => nodes.get(id) ?? null,
      variables: { getVariableByIdAsync: async (id: string) => ({ id, name: "space/md" }) },
    },
  });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "figma");
});

describe("overflow", () => {
  test("sets which way a frame scrolls and returns the previous value", async () => {
    const list = screen("list", 300);
    add(list, "long", 0, 900);
    expect(await scroll("list", { overflow: "VERTICAL" })).toEqual({
      nodeId: "list",
      nodeName: "list",
      previous: { overflow: "NONE" },
      applied: { overflow: "VERTICAL" },
      verified: true,
    });
    expect(list.overflowDirection).toBe("VERTICAL");
    expect(await scroll("list", { overflow: "NONE" })).toMatchObject({
      previous: { overflow: "VERTICAL" },
    });
  });

  test("says when there is nothing to scroll, leaving fixed and hidden layers out", async () => {
    const list = screen("list", 300);
    add(list, "hidden", 0, 900).visible = false;
    add(list, "tall and fixed", 0, 900);
    list.numberOfFixedChildren = 1;
    const nothing = {
      notes: [expect.stringContaining('everything in "list" fits inside it (390 x 300)')],
    };
    expect(await scroll("list", { overflow: "VERTICAL" })).toMatchObject(nothing);
    expect(await scroll("list", { overflow: "NONE" })).not.toHaveProperty("notes");

    // Only the direction it scrolls in counts.
    list.numberOfFixedChildren = 0;
    expect(await scroll("list", { overflow: "HORIZONTAL" })).toMatchObject(nothing);
    nodes.get("tall and fixed")?.remove();
    Object.assign(add(list, "wide", 0, 50), { width: 600 });
    expect(await scroll("list", { overflow: "VERTICAL" })).toMatchObject(nothing);
    expect(await scroll("list", { overflow: "HORIZONTAL" })).not.toHaveProperty("notes");
    expect(await scroll("list", { overflow: "BOTH" })).not.toHaveProperty("notes");
  });

  test("changes nothing when the other half of the request is impossible", async () => {
    const home = screen("home", 844);
    await expect(scroll("home", { overflow: "VERTICAL", fixed: true })).rejects.toThrow(
      "the parent of home is a PAGE"
    );
    expect(home.overflowDirection).toBe("NONE");
  });

  test("fails when Figma does not take the setting", async () => {
    Object.defineProperty(screen("home", 844), "overflowDirection", {
      get: () => "NONE",
      set() {},
    });
    await expect(scroll("home", { overflow: "VERTICAL" })).rejects.toThrow(
      "Figma did not confirm the change on home"
    );
  });

  test("works on frames and components, not on other layers or instances", async () => {
    screen("component", 300, "COMPONENT");
    screen("instance", 300, "INSTANCE");
    add(screen("home", 844), "shape", 0, 50, "RECTANGLE");
    const inside = new Frame("I1:2;3:4", "FRAME", 0, 10);
    page.appendChild(inside);
    expect(
      await scroll(["component", "shape", "instance", "I1:2;3:4"], { overflow: "VERTICAL" })
    ).toMatchObject({
      updatedCount: 1,
      failedCount: 3,
      results: [
        { applied: { overflow: "VERTICAL" } },
        { error: expect.stringContaining("needs a frame or component, but shape is a RECTANGLE") },
        { error: expect.stringContaining("set it on the main component") },
        { error: expect.stringContaining("set it on the main component") },
      ],
    });
  });
});

describe("fixed", () => {
  test("keeps a layer in place by moving it just under the ones already fixed", async () => {
    const home = screen("home", 844);
    home.numberOfFixedChildren = 1;
    expect(await scroll("home head", { fixed: true })).toEqual({
      nodeId: "home head",
      nodeName: "home head",
      previous: { fixed: false, x: 0, y: 0, constraints: { horizontal: "MIN", vertical: "MIN" } },
      applied: { fixed: true, x: 0, y: 0, constraints: { horizontal: "MIN", vertical: "MIN" } },
      verified: true,
    });
    expect(order(home)).toBe("body head* bar*");
  });

  test("lets a layer scroll again, on top of the scrolling ones", async () => {
    const home = screen("home", 844);
    home.numberOfFixedChildren = 2;
    expect(await scroll("home bar", { fixed: false })).toMatchObject({
      previous: { fixed: true },
      applied: { fixed: false },
    });
    expect(order(home)).toBe("head bar body*");
  });

  test("keeps the stacking order of layers fixed or released together", async () => {
    const home = screen("home", 844);
    add(home, "home status", 0, 20);
    await scroll(["home head", "home status"], { fixed: true });
    expect(order(home)).toBe("body bar head* status*");
    await scroll(["home status", "home head"], { fixed: false });
    expect(order(home)).toBe("body bar head status");
  });

  test("changes nothing when the layer already is as asked", async () => {
    const home = screen("home", 844);
    home.numberOfFixedChildren = 2;
    await scroll(["home body", "home bar"], { fixed: true });
    expect(order(home)).toBe("head body* bar*");
    await scroll("home head", { fixed: false });
    expect(order(home)).toBe("head body* bar*");
  });

  test("needs a frame directly around the layer, outside of instances", async () => {
    const home = screen("home", 844);
    const group = new Frame("group", "GROUP", 0, 100);
    home.appendChild(group);
    add(group, "grouped", 0, 50);
    screen("instance", 844, "INSTANCE");
    expect(await scroll(["home", "grouped", "instance bar"], { fixed: true })).toMatchObject({
      failedCount: 3,
      results: [
        { error: expect.stringContaining("the parent of home is a PAGE") },
        { error: expect.stringContaining("the parent of grouped is a GROUP") },
        { error: expect.stringContaining("set it on the main component") },
      ],
    });
  });

  // Played in Figma: pinned to the top of a 1600 px screen, a bottom bar never comes into view.
  test("pins a layer in the lower half to the bottom, so a shorter device still shows it", async () => {
    const home = screen("home", 1600);
    expect(await scroll("home bar", { fixed: true })).toMatchObject({
      previous: { constraints: { horizontal: "MIN", vertical: "MIN" } },
      applied: { constraints: { horizontal: "MIN", vertical: "MAX" } },
    });
    expect(await scroll("home head", { fixed: true })).toMatchObject({
      applied: { constraints: { horizontal: "MIN", vertical: "MIN" } },
    });
  });

  test("says how to pin a group, which has no constraints of its own", async () => {
    const home = screen("home", 1600);
    add(home, "group", 1500, 100, "GROUP");
    Reflect.deleteProperty(home.children[3], "constraints");
    expect(await scroll("group", { fixed: true })).toMatchObject({
      applied: { fixed: true },
      notes: [expect.stringContaining("pin the layers inside it")],
    });
  });

  test("keeps a vertical constraint someone chose", async () => {
    const home = screen("home", 1600);
    home.children[2].constraints = { horizontal: "STRETCH", vertical: "CENTER" };
    expect(await scroll("home bar", { fixed: true })).toMatchObject({
      applied: { constraints: { horizontal: "STRETCH", vertical: "CENTER" } },
    });
  });
});

describe("fixed layers in auto layout", () => {
  test("leave the layout, with padding in their place so that nothing else moves", async () => {
    const home = autoLayout(screen("home", 844), { hugs: true, paddingBottom: 5 });
    home.children[1].layoutSizingVertical = "FILL";
    const before = places(home);
    expect(await scroll(["home head", "home bar"], { fixed: true })).toMatchObject({
      failedCount: 0,
      results: [
        {
          applied: { fixed: true, constraints: { horizontal: "STRETCH", vertical: "MAX" } },
          parentPadding: { paddingBottom: { previous: 5, applied: 87 } },
        },
        {
          applied: { fixed: true, constraints: { horizontal: "STRETCH", vertical: "MIN" } },
          parentPadding: { paddingTop: { previous: 0, applied: 70 } },
        },
      ],
    });
    expect(order(home)).toBe("body head* bar*");
    expect(places(home)).toEqual(before);
    expect(home.children.map((layer) => layer.constraints)).toEqual([
      { horizontal: "MIN", vertical: "MIN" },
      { horizontal: "STRETCH", vertical: "MIN" },
      { horizontal: "STRETCH", vertical: "MAX" },
    ]);
  });

  test("say which variable the padding is no longer linked to", async () => {
    const home = autoLayout(screen("home", 844), { paddingBottom: 16 });
    home.setBoundVariable("paddingBottom", { id: "V:1" });
    expect(await scroll("home bar", { fixed: true })).toMatchObject({
      parentPadding: { paddingBottom: { previous: 16, applied: 98, unlinkedVariable: "space/md" } },
    });
  });

  test("keep the padding linked when they are refused or the variable cannot be read", async () => {
    const spread = autoLayout(screen("spread", 1200, "FRAME", 400), {
      spaceBetween: true,
      paddingBottom: 16,
    });
    spread.setBoundVariable("paddingBottom", { id: "V:1" });
    const before = places(spread);
    const unchanged = () => {
      expect(spread.boundVariables).toEqual({ paddingBottom: { id: "V:1" } });
      expect(places(spread)).toEqual(before);
      expect(spread.children[2].layoutPositioning).toBe("AUTO");
    };
    await expect(scroll("spread bar", { fixed: true })).rejects.toThrow("moving other layers");
    unchanged();
    figma.variables.getVariableByIdAsync = async () => {
      throw new Error("Unable to establish connection to Figma after 10 seconds");
    };
    await expect(scroll("spread bar", { fixed: true })).rejects.toThrow("Unable to establish");
    unchanged();
  });

  test("need no padding when they are hidden or alone", async () => {
    const home = autoLayout(screen("home", 844));
    home.children[2].visible = false;
    await scroll("home bar", { fixed: true });
    expect(home.paddingBottom).toBe(0);
    expect(order(home)).toBe("head body bar*");

    const single = autoLayout(new Frame("single", "FRAME", 0, 844));
    page.appendChild(single);
    add(single, "only", 0, 60).layoutSizingVertical = "FILL";
    expect(await scroll("only", { fixed: true })).toMatchObject({
      applied: { constraints: { vertical: "STRETCH" } },
      parentPadding: { paddingTop: { applied: 60 } },
    });
  });

  test("are refused, with everything as it was, when other layers would move", async () => {
    const middle = autoLayout(screen("home", 844), { hugs: true });
    const spread = autoLayout(screen("spread", 1200, "FRAME", 400), { spaceBetween: true });
    const before = [places(middle), places(spread)];
    const refusal = { error: expect.stringContaining("without moving other layers") };
    expect(await scroll(["home body", "spread bar"], { fixed: true })).toMatchObject({
      results: [refusal, refusal],
    });
    expect([places(middle), places(spread)]).toEqual(before);
    expect([order(middle), order(spread)]).toEqual(["head body bar", "head body bar"]);
    expect([middle.paddingTop, middle.paddingBottom, spread.paddingBottom]).toEqual([0, 0, 0]);
    expect(middle.children[1]).toMatchObject({
      layoutPositioning: "AUTO",
      layoutSizingHorizontal: "FILL",
      constraints: { horizontal: "MIN", vertical: "MIN" },
    });
  });

  test("move inside the frame when longer content had pushed them out", async () => {
    const home = autoLayout(screen("home", 844, "FRAME", 1400));
    expect(await scroll("home bar", { fixed: true })).toMatchObject({
      previous: { y: 1480 },
      applied: { y: 772, constraints: { horizontal: "STRETCH", vertical: "MAX" } },
    });
    expect(await scroll("home head", { fixed: true })).toMatchObject({
      previous: { x: 0, y: 0 },
      applied: { x: 0, y: 0 },
    });

    const wide = autoLayout(screen("wide", 844), { layoutMode: "NONE" });
    wide.children[1].x = 300;
    expect(await scroll("wide body", { fixed: true })).toMatchObject({ applied: { x: 0, y: 70 } });

    // Larger than the frame: it starts at the top instead of being pushed past it.
    const small = screen("small", 400, "FRAME", 900);
    expect(await scroll("small body", { fixed: true })).toMatchObject({ applied: { y: 0 } });
    expect(small.children[2].height).toBe(900);
  });

  test("stay where they are when they are turned but inside the frame", async () => {
    const arrow = add(screen("home", 844), "arrow", 0, 40);
    Object.assign(arrow, { turned: true, width: 40, x: 390, y: 844 });
    expect(await scroll("arrow", { fixed: true })).toMatchObject({
      applied: { x: 390, y: 844, constraints: { vertical: "MAX" } },
    });
  });

  test("stay where they are when they are a little wider than the frame", async () => {
    const home = screen("home", 844);
    Object.assign(home.children[0], { x: -10, width: 410 });
    expect(await scroll("home head", { fixed: true })).toMatchObject({ applied: { x: -10 } });
  });

  test("are left alone when they already ignore the layout", async () => {
    const home = autoLayout(screen("home", 844));
    home.children[2].layoutPositioning = "ABSOLUTE";
    expect(await scroll("home bar", { fixed: true })).not.toHaveProperty("parentPadding");
    expect(order(home)).toBe("head body bar*");
  });
});

// Played in Figma: a frame scrolls to the end of its layers, and padding does not add to that.
describe("content that ends behind a bottom bar", () => {
  const covered = {
    notes: [expect.stringContaining('the last 72 px of "home" stay behind "home bar"')],
  };
  const phone = () => autoLayout(screen("home", 844, "FRAME", 1400));

  test("is pointed out when the bar is fixed", async () => {
    phone().overflowDirection = "VERTICAL";
    expect(await scroll("home bar", { fixed: true })).toMatchObject(covered);
    expect(await scroll("home head", { fixed: true })).not.toHaveProperty("notes");
  });

  test("is pointed out when scrolling is turned on", async () => {
    phone();
    expect(await scroll(["home head", "home bar"], { fixed: true })).toMatchObject({
      results: [{ nodeId: "home bar" }, { nodeId: "home head" }],
    });
    expect(await scroll("home", { overflow: "VERTICAL" })).toMatchObject(covered);
    expect(await scroll("home", { overflow: "BOTH" })).toMatchObject(covered);
    expect(await scroll("home", { overflow: "HORIZONTAL" })).toMatchObject({
      notes: [expect.stringContaining("Nothing scrolls yet")],
    });
  });

  test("is judged without counting differences under a pixel", async () => {
    const home = phone();
    home.overflowDirection = "VERTICAL";
    Object.assign(home.children[2], { layoutPositioning: "ABSOLUTE", y: 771.6 });
    expect(await scroll("home bar", { fixed: true })).toMatchObject({
      ...covered,
      applied: { y: 771.6 },
    });
    home.children[2].y = 772.3;
    expect(await scroll("home bar", { fixed: true })).toMatchObject({ applied: { y: 772.3 } });

    add(screen("list", 300), "long", 0, 300.4);
    expect(await scroll("list", { overflow: "VERTICAL" })).toMatchObject({
      notes: [expect.stringContaining("Nothing scrolls yet")],
    });
  });

  test("is no problem when everything fits, or for a small button", async () => {
    const tall = autoLayout(screen("tall", 844), { hugs: true, overflowDirection: "VERTICAL" });
    expect(await scroll("tall bar", { fixed: true })).not.toHaveProperty("notes");
    expect(order(tall)).toBe("head body bar*");

    const home = phone();
    home.overflowDirection = "BOTH";
    const button = add(home, "button", 0, 56);
    Object.assign(button, { layoutPositioning: "ABSOLUTE", width: 56, x: 310, y: 788 });
    expect(await scroll("button", { fixed: true })).not.toHaveProperty("notes");
  });
});

describe("layers added to a frame with a fixed bar", () => {
  const screens = () => {
    const plain = screen("plain", 844);
    const auto = autoLayout(screen("auto", 844));
    auto.children[2].layoutPositioning = "ABSOLUTE";
    for (const frame of [plain, auto]) frame.numberOfFixedChildren = 1;
    return [plain, auto];
  };
  // The fakes only have the members these tools use.
  const asScene = (layer: Layer) => layer as unknown as SceneNode;

  test("go under the bar, so they scroll and the bar stays fixed", async () => {
    for (const frame of screens()) {
      await appendToParentIfProvided(
        asScene(new Frame(`${frame.id} new`, "FRAME", 0, 80)),
        frame.id
      );
      expect(order(frame)).toBe("head body new bar*");
      page.appendChild(new Frame(`${frame.id} moved`, "FRAME", 0, 80));
      await reparentNodes({ nodeIds: [`${frame.id} moved`], params: { parentId: frame.id } });
      expect(order(frame)).toBe("head body new moved bar*");
    }
  });

  test("a drawing goes under the bar as well", async () => {
    const [plain] = screens();
    const drawing = new Frame("plain drawing", "FRAME", 0, 24);
    Object.assign(figma, { createNodeFromSvg: () => drawing });
    await createSvg({ nodeIds: [], params: { svgText: "<svg/>", parentId: "plain" } });
    expect(order(plain)).toBe("head body drawing bar*");
  });

  test("bringing a fixed layer to the front keeps it fixed", async () => {
    const [plain] = screens();
    plain.numberOfFixedChildren = 2;
    await reparentNodes({ nodeIds: ["plain body"], params: { parentId: "plain" } });
    expect(order(plain)).toBe("head bar* body*");
  });

  test("a new group goes under the bar, unless it only holds fixed layers", async () => {
    const [plain] = screens();
    const indexes: unknown[] = [];
    Object.assign(figma, {
      group: (layers: Layer[], parent: Frame, index?: number) => {
        indexes.push(index);
        return { id: "g", name: "Group", parent, children: layers };
      },
    });
    await groupNodes({ nodeIds: ["plain head", "plain body"], params: {} });
    await groupNodes({ nodeIds: ["plain body", "plain bar"], params: {} });
    await groupNodes({ nodeIds: ["plain bar"], params: {} });
    Object.assign(figma, {
      union: (layers: Layer[], parent: Frame, index?: number) => {
        indexes.push(index);
        return { id: "u", name: "Union", parent, children: layers };
      },
    });
    const shapes = {
      nodeIds: ["plain head", "plain body"],
      params: { operation: "UNION" },
    } as const;
    await booleanOperation({ ...shapes, nodeIds: [...shapes.nodeIds] });
    plain.numberOfFixedChildren = 0;
    await groupNodes({ nodeIds: ["plain bar"], params: {} });
    // Without an index Figma puts it at the very top.
    expect(indexes).toEqual([2, 2, undefined, 2, undefined]);
  });
});

test("is not available in FigJam", async () => {
  Object.assign(globalThis, { figma: { editorType: "figjam" } });
  await expect(scroll("home", { overflow: "VERTICAL" })).rejects.toThrow(
    "set_scroll_behavior is not available in FigJam"
  );
});
