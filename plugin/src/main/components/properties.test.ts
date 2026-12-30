import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  addComponentProperty,
  bindComponentProperty,
  deleteComponentProperty,
  editComponentProperty,
  resolvePropertyKey,
} from "./properties";

type Definition = { type: string; defaultValue: string | boolean; preferredValues?: unknown[] };
type FakeNode = {
  id: string;
  type: string;
  name: string;
  parent: FakeNode | null;
  key?: string;
  componentPropertyReferences?: Record<string, string> | null;
};

let nodes: Map<string, FakeNode>;
let nextKey: number;

const page: FakeNode = { id: "0:1", type: "PAGE", name: "Page", parent: null };

const add = <T extends FakeNode>(node: T): T => {
  nodes.set(node.id, node);
  return node;
};

const layer = (id: string, type: string, parent: FakeNode, extra: Partial<FakeNode> = {}) =>
  add({ id, type, name: `${type} ${id}`, parent, componentPropertyReferences: null, ...extra });

const owner = (id: string, type: string, name: string, parent: FakeNode = page) => {
  const definitions: Record<string, Definition> = {};
  return add({
    id,
    type,
    name,
    parent,
    definitions,
    get componentPropertyDefinitions() {
      return definitions;
    },
    addComponentProperty(
      propertyName: string,
      propertyType: string,
      defaultValue: string | boolean,
      options?: { preferredValues?: unknown[] }
    ) {
      const key = propertyType === "VARIANT" ? propertyName : `${propertyName}#${nextKey++}:0`;
      definitions[key] = { type: propertyType, defaultValue, ...options };
      return key;
    },
    editComponentProperty(key: string, update: { name?: string; defaultValue?: string }) {
      const definition = { ...definitions[key], ...("defaultValue" in update ? update : {}) };
      delete definitions[key];
      const suffix = key.match(/#.*$/)?.[0] ?? "";
      const newKey = update.name ? `${update.name}${suffix}` : key;
      definitions[newKey] = { type: definition.type, defaultValue: definition.defaultValue };
      return newKey;
    },
    deleteComponentProperty(key: string) {
      delete definitions[key];
    },
  });
};

let buttonSet: ReturnType<typeof owner>;
let card: ReturnType<typeof owner>;

beforeEach(() => {
  nodes = new Map();
  nextKey = 1;
  buttonSet = owner("10:0", "COMPONENT_SET", "Button");
  const variant = owner("10:1", "COMPONENT", "Type=Primary", buttonSet);
  layer("10:2", "TEXT", variant);
  layer("10:3", "INSTANCE", variant);
  layer("10:4", "VECTOR", variant);
  card = owner("20:0", "COMPONENT", "Card");
  layer("20:1", "TEXT", card);
  // Ignores writes, so verification must catch it.
  Object.defineProperty(layer("20:2", "TEXT", card), "componentPropertyReferences", {
    get: () => null,
    set: () => {},
  });
  layer("30:0", "COMPONENT", page, { key: "icon-key", name: "Icon" });
  layer("40:1", "TEXT", page);
  Object.assign(globalThis, {
    figma: {
      editorType: "figma",
      getNodeByIdAsync: async (id: string) => nodes.get(id) ?? null,
    },
  });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "figma");
});

describe("add_component_property", () => {
  test("adds a TEXT property on a set and binds a layer inside a variant", async () => {
    const result = await addComponentProperty({
      nodeIds: ["10:0"],
      params: { name: "Label", type: "TEXT", defaultValue: "Button", bindTo: ["10:2"] },
    });
    expect(result).toEqual({
      componentId: "10:0",
      componentName: "Button",
      propertyKey: "Label#1:0",
      name: "Label",
      type: "TEXT",
      definition: { type: "TEXT", defaultValue: "Button" },
      boundLayers: [{ nodeId: "10:2", nodeName: "TEXT 10:2", field: "characters" }],
    });
    expect(nodes.get("10:2")?.componentPropertyReferences).toEqual({ characters: "Label#1:0" });
  });

  test("adds an INSTANCE_SWAP property with preferred values", async () => {
    const result = await addComponentProperty({
      nodeIds: ["10:0"],
      params: {
        name: "Icon",
        type: "INSTANCE_SWAP",
        defaultValue: "30:0",
        preferredValues: ["30:0"],
        bindTo: ["10:3"],
      },
    });
    expect(result).toMatchObject({
      definition: {
        type: "INSTANCE_SWAP",
        defaultValue: "30:0",
        preferredValues: [{ type: "COMPONENT", key: "icon-key" }],
      },
      boundLayers: [{ nodeId: "10:3", field: "mainComponent" }],
    });
  });

  test("points variants to their set", async () => {
    await expect(
      addComponentProperty({
        nodeIds: ["10:1"],
        params: { name: "Label", type: "TEXT", defaultValue: "x" },
      })
    ).rejects.toThrow(
      'add_component_property: 10:1 is a variant of "Button"; component properties live on the component set, so pass 10:0'
    );
  });

  test("refuses VARIANT on a standalone component", async () => {
    await expect(
      addComponentProperty({
        nodeIds: ["20:0"],
        params: { name: "Size", type: "VARIANT", defaultValue: "Small" },
      })
    ).rejects.toThrow("VARIANT properties need a component set. Use create_variant_matrix");
  });

  test("validates bind targets before adding the property", async () => {
    await expect(
      addComponentProperty({
        nodeIds: ["10:0"],
        params: { name: "Icon", type: "INSTANCE_SWAP", defaultValue: "30:0", bindTo: ["10:4"] },
      })
    ).rejects.toThrow("but bindTo 10:4 is a VECTOR. Make the icon a component");
    await expect(
      addComponentProperty({
        nodeIds: ["20:0"],
        params: { name: "Title", type: "TEXT", defaultValue: "x", bindTo: ["40:1"] },
      })
    ).rejects.toThrow('bindTo 40:1 is not a layer inside "Card" (20:0)');
    expect(buttonSet.definitions).toEqual({});
    expect(card.definitions).toEqual({});
  });

  test("removes the property again when Figma does not confirm a binding", async () => {
    await expect(
      addComponentProperty({
        nodeIds: ["20:0"],
        params: { name: "Title", type: "TEXT", defaultValue: "x", bindTo: ["20:1", "20:2"] },
      })
    ).rejects.toThrow(
      'could not bind "Title", so it was removed again: Figma did not confirm the characters reference on 20:2'
    );
    expect(card.definitions).toEqual({});
  });
});

describe("edit_component_property", () => {
  test("renames by display name and returns both keys", async () => {
    await addComponentProperty({
      nodeIds: ["20:0"],
      params: { name: "Title", type: "TEXT", defaultValue: "x" },
    });
    const result = await editComponentProperty({
      nodeIds: ["20:0"],
      params: { property: "Title", name: "Heading", defaultValue: "Hello" },
    });
    expect(result).toEqual({
      componentId: "20:0",
      componentName: "Card",
      previousKey: "Title#1:0",
      propertyKey: "Heading#1:0",
      previous: { type: "TEXT", defaultValue: "x" },
      definition: { type: "TEXT", defaultValue: "Hello" },
    });
  });

  test("follows Figma's limits on VARIANT defaults and preferred values", async () => {
    buttonSet.definitions.Type = { type: "VARIANT", defaultValue: "Primary" };
    buttonSet.definitions["Label#9:0"] = { type: "TEXT", defaultValue: "x" };
    await expect(
      editComponentProperty({
        nodeIds: ["10:0"],
        params: { property: "Type", defaultValue: "Ghost" },
      })
    ).rejects.toThrow("Figma cannot change the default of a VARIANT property");
    await expect(
      editComponentProperty({
        nodeIds: ["10:0"],
        params: { property: "Label", preferredValues: ["30:0"] },
      })
    ).rejects.toThrow("preferredValues is only supported for INSTANCE_SWAP properties");
  });
});

describe("delete_component_property", () => {
  test("requires confirm and refuses VARIANT properties", async () => {
    buttonSet.definitions.Type = { type: "VARIANT", defaultValue: "Primary" };
    await expect(
      deleteComponentProperty({ nodeIds: ["10:0"], params: { property: "Type", confirm: false } })
    ).rejects.toThrow("delete_component_property requires confirm: true");
    await expect(
      deleteComponentProperty({ nodeIds: ["10:0"], params: { property: "Type", confirm: true } })
    ).rejects.toThrow("Figma cannot delete VARIANT properties");
  });

  test("deletes by display name", async () => {
    buttonSet.definitions["Show icon#4:0"] = { type: "BOOLEAN", defaultValue: true };
    expect(
      await deleteComponentProperty({
        nodeIds: ["10:0"],
        params: { property: "Show icon", confirm: true },
      })
    ).toEqual({
      componentId: "10:0",
      componentName: "Button",
      deletedKey: "Show icon#4:0",
      type: "BOOLEAN",
    });
    expect(buttonSet.definitions).toEqual({});
  });
});

describe("bind_component_property", () => {
  beforeEach(() => {
    buttonSet.definitions.Type = { type: "VARIANT", defaultValue: "Primary" };
    buttonSet.definitions["Label#7:0"] = { type: "TEXT", defaultValue: "Button" };
    card.definitions["Title#1:0"] = { type: "TEXT", defaultValue: "x" };
    card.definitions["Heading#2:0"] = { type: "TEXT", defaultValue: "y" };
    card.definitions["Show#3:0"] = { type: "BOOLEAN", defaultValue: true };
    Object.assign(nodes.get("20:1") ?? {}, {
      componentPropertyReferences: { characters: "Title#1:0", visible: "Show#3:0" },
    });
  });

  test("links a layer inside a variant to a property of the set", async () => {
    expect(
      await bindComponentProperty({
        nodeIds: ["10:2"],
        params: { field: "characters", property: "Label" },
      })
    ).toEqual({
      nodeId: "10:2",
      nodeName: "TEXT 10:2",
      componentId: "10:0",
      field: "characters",
      previousKey: null,
      propertyKey: "Label#7:0",
    });
    expect(nodes.get("10:2")?.componentPropertyReferences).toEqual({ characters: "Label#7:0" });
  });

  test("moves a field to another property and keeps the layer's other links", async () => {
    expect(
      await bindComponentProperty({
        nodeIds: ["20:1"],
        params: { field: "characters", property: "Heading" },
      })
    ).toMatchObject({ previousKey: "Title#1:0", propertyKey: "Heading#2:0" });
    expect(nodes.get("20:1")?.componentPropertyReferences).toEqual({
      characters: "Heading#2:0",
      visible: "Show#3:0",
    });
  });

  test("unlinks only the given field when property is null", async () => {
    expect(
      await bindComponentProperty({
        nodeIds: ["20:1"],
        params: { field: "characters", property: null },
      })
    ).toMatchObject({ previousKey: "Title#1:0", propertyKey: null });
    expect(nodes.get("20:1")?.componentPropertyReferences).toEqual({ visible: "Show#3:0" });
  });

  test("refuses a property that drives a different field", async () => {
    await expect(
      bindComponentProperty({
        nodeIds: ["20:1"],
        params: { field: "characters", property: "Show" },
      })
    ).rejects.toThrow(
      'bind_component_property: "Show#3:0" is a BOOLEAN property, which drives visible, not characters'
    );
    await expect(
      bindComponentProperty({
        nodeIds: ["10:2"],
        params: { field: "characters", property: "Type" },
      })
    ).rejects.toThrow('"Type" is a VARIANT property, which cannot drive a layer');
  });

  test("refuses a layer whose type cannot take the field", async () => {
    await expect(
      bindComponentProperty({
        nodeIds: ["10:4"],
        params: { field: "characters", property: "Label" },
      })
    ).rejects.toThrow("a TEXT property drives text content, but 10:4 is a VECTOR");
  });

  test("refuses layers outside a component, reporting them per node in a batch", async () => {
    expect(
      await bindComponentProperty({
        nodeIds: ["40:1", "20:1"],
        params: { field: "characters", property: "Heading" },
      })
    ).toMatchObject({
      updatedCount: 1,
      failedCount: 1,
      results: [
        { nodeId: "40:1", error: "bind_component_property: 40:1 is not inside a component" },
        { nodeId: "20:1", propertyKey: "Heading#2:0" },
      ],
    });
  });

  test("fails when Figma does not confirm the change", async () => {
    await expect(
      bindComponentProperty({
        nodeIds: ["20:2"],
        params: { field: "characters", property: "Title" },
      })
    ).rejects.toThrow("Figma did not confirm the characters reference on 20:2");
  });
});

describe("linking layers of a component set Figma is still setting up", () => {
  const REFUSED =
    "in set_componentPropertyReferences: Could not create a new component property reference.";
  const realSetTimeout = globalThis.setTimeout;

  /**
   * For about half a second after a set is created, Figma can hide its layers' links and refuse
   * new ones, then bring the links back. Returns how many writes were tried.
   */
  const settleAfter = (id: string, refusals: number, links: Record<string, string>) => {
    let current = links;
    let writes = 0;
    Object.defineProperty(nodes.get(id), "componentPropertyReferences", {
      get: () => (writes < refusals ? {} : current),
      set: (value: Record<string, string>) => {
        writes += 1;
        if (writes <= refusals) throw new Error(REFUSED);
        current = value;
      },
    });
    return () => writes;
  };

  beforeEach(() => {
    buttonSet.definitions["Label#7:0"] = { type: "TEXT", defaultValue: "Button" };
    buttonSet.definitions["Title#8:0"] = { type: "TEXT", defaultValue: "Title" };
    // Skip the real waiting between attempts.
    Object.assign(globalThis, { setTimeout: (run: () => void) => realSetTimeout(run, 0) });
  });

  afterEach(() => {
    Object.assign(globalThis, { setTimeout: realSetTimeout });
  });

  test("bind_component_property waits, then keeps the links that were hidden", async () => {
    settleAfter("10:2", 3, { characters: "Label#7:0", visible: "Show#9:0" });
    expect(
      await bindComponentProperty({
        nodeIds: ["10:2"],
        params: { field: "characters", property: "Title" },
      })
    ).toMatchObject({ previousKey: "Label#7:0", propertyKey: "Title#8:0" });
    expect(nodes.get("10:2")?.componentPropertyReferences).toEqual({
      characters: "Title#8:0",
      visible: "Show#9:0",
    });
  });

  test("add_component_property waits before linking bindTo layers", async () => {
    settleAfter("10:2", 3, {});
    expect(
      await addComponentProperty({
        nodeIds: ["10:0"],
        params: { name: "Text", type: "TEXT", defaultValue: "x", bindTo: ["10:2"] },
      })
    ).toMatchObject({ propertyKey: "Text#1:0", boundLayers: [{ nodeId: "10:2" }] });
    expect(nodes.get("10:2")?.componentPropertyReferences).toEqual({ characters: "Text#1:0" });
  });

  test("gives up with Figma's own message when it never settles", async () => {
    settleAfter("10:2", Infinity, {});
    await expect(
      bindComponentProperty({
        nodeIds: ["10:2"],
        params: { field: "characters", property: "Title" },
      })
    ).rejects.toThrow(REFUSED);
  });

  test("does not retry a refusal that cannot pass", async () => {
    let writes = 0;
    Object.defineProperty(nodes.get("10:2"), "componentPropertyReferences", {
      get: () => ({}),
      set: () => {
        writes += 1;
        throw new Error("Cannot set component property references on instance sublayer");
      },
    });
    await expect(
      bindComponentProperty({
        nodeIds: ["10:2"],
        params: { field: "characters", property: "Title" },
      })
    ).rejects.toThrow("on instance sublayer");
    expect(writes).toBe(1);
  });

  test("writes nothing when no link is visible to remove, as it could erase hidden ones", async () => {
    const writes = settleAfter("10:2", 1, { visible: "Show#9:0" });
    expect(
      await bindComponentProperty({
        nodeIds: ["10:2"],
        params: { field: "characters", property: null },
      })
    ).toMatchObject({ previousKey: null, propertyKey: null });
    expect(writes()).toBe(0);
  });
});

test("resolvePropertyKey lists keys when a display name is ambiguous or missing", () => {
  const keys = ["Label#1:0", "Label#2:0", "Size"];
  expect(resolvePropertyKey(keys, "Size", "t", "X")).toBe("Size");
  expect(resolvePropertyKey(keys, "Label#2:0", "t", "X")).toBe("Label#2:0");
  expect(() => resolvePropertyKey(keys, "Label", "t", "X")).toThrow(
    'property name "Label" is ambiguous on X; pass one of these keys instead: Label#1:0, Label#2:0'
  );
  expect(() => resolvePropertyKey(keys, "Nope", "t", "X")).toThrow(
    'X has no property "Nope". Properties: Label#1:0, Label#2:0, Size'
  );
});
