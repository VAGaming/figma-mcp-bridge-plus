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
};

let nodes: Map<string, FakeNode>;

const add = (node: FakeNode): FakeNode => {
  nodes.set(node.id, node);
  return node;
};

const container = (id: string, name: string): FakeNode =>
  add({ id, type: "FRAME", name, parent: null, appendChild: () => {} });

/** Wraps the layers in a new parent, as figma.group and the boolean operations do. */
const wrap =
  (type: string, name: string, extra: Partial<FakeNode> = {}) =>
  (children: FakeNode[], parent: FakeNode) => {
    const wrapper = add({ id: "90:0", type, name, parent, children, ...extra });
    for (const child of children) child.parent = wrapper;
    return wrapper;
  };

const booleanNode = (operation: string, name: string) =>
  wrap("BOOLEAN_OPERATION", name, { booleanOperation: operation });

beforeEach(() => {
  nodes = new Map();
  const left = container("1:0", "Left");
  const right = container("2:0", "Right");
  add({ id: "1:1", type: "RECTANGLE", name: "Square", parent: left });
  add({ id: "1:2", type: "ELLIPSE", name: "Circle", parent: left });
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
