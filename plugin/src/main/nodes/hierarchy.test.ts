import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { booleanOperation, groupNodes } from "./hierarchy";

type FakeNode = {
  id: string;
  type: string;
  name: string;
  parent: FakeNode | null;
  booleanOperation?: string;
  children?: FakeNode[];
  appendChild?: () => void;
} & Record<string, unknown>;

let nodes: Map<string, FakeNode>;

const add = (node: FakeNode): FakeNode => {
  nodes.set(node.id, node);
  return node;
};

const container = (id: string, name: string): FakeNode =>
  add({ id, type: "FRAME", name, parent: null, appendChild: () => {} });

/**
 * Wraps the layers in a new parent, as figma.group and the boolean operations do. Like Figma, it
 * keeps them in stacking order (here: the order they were added), lowest first.
 */
const wrap =
  (type: string, name: string, extra: Partial<FakeNode> = {}) =>
  (layers: FakeNode[], parent: FakeNode) => {
    const order = [...nodes.keys()];
    const children = [...layers].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    const wrapper = add({ id: "90:0", type, name, parent, children, ...extra });
    for (const child of children) child.parent = wrapper;
    return wrapper;
  };

const solid = (r: number, g: number, b: number) => [{ type: "SOLID", color: { r, g, b } }];
const FIGMA_GREY = solid(0.85, 0.85, 0.85);

/** Everything a layer passes on to a boolean result. */
const look = (overrides: Record<string, unknown> = {}) => ({
  fills: FIGMA_GREY,
  fillStyleId: "",
  strokes: [],
  strokeStyleId: "",
  strokeWeight: 1,
  strokeAlign: "INSIDE",
  strokeJoin: "MITER",
  dashPattern: [],
  effects: [],
  effectStyleId: "",
  ...overrides,
});

const booleanNode = (operation: string, name: string) =>
  wrap("BOOLEAN_OPERATION", name, {
    booleanOperation: operation,
    ...look(),
    async setFillStyleIdAsync(id: string) {
      this.fillStyleId = id;
    },
    async setStrokeStyleIdAsync(id: string) {
      this.strokeStyleId = id;
    },
    async setEffectStyleIdAsync(id: string) {
      this.effectStyleId = id;
    },
  });

const squareLook = look({ fills: solid(0.3, 0.27, 0.9), fillStyleId: "S:brand," });
const circleLook = look({
  fills: solid(0.96, 0.62, 0.04),
  strokes: solid(0, 0, 0),
  strokeStyleId: "S:outline,",
  strokeWeight: 3,
  strokeAlign: "OUTSIDE",
  strokeJoin: "ROUND",
  dashPattern: [4, 2],
  effects: [{ type: "LAYER_BLUR", radius: 4 }],
  effectStyleId: "S:soft,",
});

beforeEach(() => {
  nodes = new Map();
  const left = container("1:0", "Left");
  const right = container("2:0", "Right");
  add({ id: "1:1", type: "RECTANGLE", name: "Square", parent: left, ...squareLook });
  add({ id: "1:2", type: "ELLIPSE", name: "Circle", parent: left, ...circleLook });
  add({ id: "2:1", type: "ELLIPSE", name: "Dot", parent: right });
  Object.assign(globalThis, {
    figma: {
      editorType: "figma",
      getNodeByIdAsync: async (id: string) => nodes.get(id) ?? null,
      group: wrap("GROUP", "Group"),
      union: booleanNode("UNION", "Union"),
      subtract: booleanNode("SUBTRACT", "Subtract"),
      intersect: booleanNode("INTERSECT", "Intersect"),
      exclude: booleanNode("EXCLUDE", "Exclude"),
    },
  });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "figma");
});

describe("group_nodes", () => {
  test("groups inside the parent the nodes share", async () => {
    expect(await groupNodes({ nodeIds: ["1:1", "1:2"], params: { name: "Badge" } })).toEqual({
      nodeId: "90:0",
      nodeName: "Badge",
      parentId: "1:0",
      childIds: ["1:1", "1:2"],
    });
  });

  test("needs parentId when the nodes have different parents", async () => {
    await expect(groupNodes({ nodeIds: ["1:1", "2:1"], params: {} })).rejects.toThrow(
      "group_nodes requires all nodes to share a parent, or pass parentId explicitly"
    );
    expect(
      await groupNodes({ nodeIds: ["1:1", "2:1"], params: { parentId: "2:0" } })
    ).toMatchObject({ parentId: "2:0" });
  });
});

describe("boolean_operation", () => {
  test("combines the layers with the requested operation, in the parent they share", async () => {
    expect(
      await booleanOperation({ nodeIds: ["1:1", "1:2"], params: { operation: "SUBTRACT" } })
    ).toEqual({
      nodeId: "90:0",
      nodeName: "Subtract",
      booleanOperation: "SUBTRACT",
      parentId: "1:0",
      childIds: ["1:1", "1:2"],
    });
  });

  for (const operation of ["UNION", "INTERSECT", "EXCLUDE"] as const) {
    test(`supports ${operation}`, async () => {
      expect(
        await booleanOperation({ nodeIds: ["1:1", "1:2"], params: { operation } })
      ).toMatchObject({ booleanOperation: operation });
    });
  }

  // https://help.figma.com/hc/en-us/articles/360039957534
  for (const operation of ["UNION", "INTERSECT", "EXCLUDE"] as const) {
    test(`${operation} looks like the top layer, as in Figma`, async () => {
      await booleanOperation({ nodeIds: ["1:2", "1:1"], params: { operation } });
      expect(nodes.get("90:0")).toMatchObject(circleLook);
    });
  }

  test("SUBTRACT looks like the lowest layer, whatever order the ids are in", async () => {
    await booleanOperation({ nodeIds: ["1:2", "1:1"], params: { operation: "SUBTRACT" } });
    expect(nodes.get("90:0")).toMatchObject(squareLook);
  });

  test("keeps Figma's default look where the layer has none or mixes several", async () => {
    const left = nodes.get("1:0") ?? null;
    add({ id: "1:3", type: "GROUP", name: "Icon", parent: left });
    await booleanOperation({ nodeIds: ["1:1", "1:3"], params: { operation: "UNION" } });
    expect(nodes.get("90:0")).toMatchObject(look());

    const mixed = Symbol("mixed");
    const text = look({ fills: mixed, fillStyleId: mixed, strokeWeight: mixed, strokeJoin: mixed });
    add({ id: "1:4", type: "TEXT", name: "Label", parent: left, ...text });
    add({ id: "1:5", type: "TEXT", name: "Label 2", parent: left, ...text });
    await booleanOperation({ nodeIds: ["1:4", "1:5"], params: { operation: "UNION" } });
    expect(nodes.get("90:0")).toMatchObject(look());
  });

  test("names the result and puts it under parentId when given", async () => {
    expect(
      await booleanOperation({
        nodeIds: ["1:1", "2:1"],
        params: { operation: "UNION", name: "Logo", parentId: "2:0" },
      })
    ).toMatchObject({ nodeName: "Logo", parentId: "2:0" });
  });

  test("needs at least two layers", async () => {
    await expect(
      booleanOperation({ nodeIds: ["1:1"], params: { operation: "UNION" } })
    ).rejects.toThrow("boolean_operation requires at least 2 nodeIds");
  });

  test("needs parentId when the layers have different parents", async () => {
    await expect(
      booleanOperation({ nodeIds: ["1:1", "2:1"], params: { operation: "UNION" } })
    ).rejects.toThrow(
      "boolean_operation requires all nodes to share a parent, or pass parentId explicitly"
    );
  });

  test("is only available in Figma Design", async () => {
    Object.assign(globalThis, { figma: { editorType: "figjam" } });
    await expect(
      booleanOperation({ nodeIds: ["1:1", "1:2"], params: { operation: "UNION" } })
    ).rejects.toThrow("boolean_operation is only available in Figma Design");
  });
});
