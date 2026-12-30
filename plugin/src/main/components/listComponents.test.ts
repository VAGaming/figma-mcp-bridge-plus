import { afterEach, beforeEach, expect, test } from "bun:test";
import { listComponents } from "./listComponents";

type FakeNode = {
  id: string;
  type: string;
  name: string;
  key?: string;
  parent?: FakeNode;
  children?: FakeNode[];
};

const withDescendants = (nodes: FakeNode[]): FakeNode[] =>
  nodes.flatMap((node) => [node, ...withDescendants(node.children ?? [])]);

/** Like Figma, finds matches at any depth, so variants come back as well as their set. */
const makePage = (id: string, name: string, children: FakeNode[], loadAsync = async () => {}) => {
  const all = withDescendants(children);
  for (const node of all) for (const child of node.children ?? []) child.parent = node;
  return {
    id,
    type: "PAGE",
    name,
    loadAsync,
    findAllWithCriteria: ({ types }: { types: string[] }) =>
      all.filter((node) => types.includes(node.type)),
  };
};

const installFigma = (pages: ReturnType<typeof makePage>[], editorType = "figma") =>
  Object.assign(globalThis, {
    figma: { editorType, currentPage: pages[0], root: { children: pages } },
  });

let library: ReturnType<typeof makePage>;
let icons: ReturnType<typeof makePage>;

beforeEach(() => {
  library = makePage("1:0", "Library", [
    {
      id: "10:0",
      type: "FRAME",
      name: "Buttons",
      children: [
        {
          id: "10:1",
          type: "COMPONENT_SET",
          name: "Button",
          key: "button-key",
          children: [
            { id: "10:2", type: "COMPONENT", name: "State=Default", key: "default-key" },
            { id: "10:3", type: "COMPONENT", name: "State=Hover", key: "hover-key" },
          ],
        },
      ],
    },
    { id: "11:0", type: "COMPONENT", name: "Card", key: "card-key" },
  ]);
  icons = makePage("2:0", "Icons", [
    { id: "20:0", type: "COMPONENT", name: "Icon/Star", key: "star-key" },
  ]);
  installFigma([library, icons]);
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "figma");
});

test("lists the current page's components, with variants only under their set", async () => {
  expect(await listComponents({ nodeIds: [], params: {} })).toEqual({
    count: 2,
    components: [
      {
        nodeId: "10:1",
        nodeName: "Button",
        type: "COMPONENT_SET",
        key: "button-key",
        page: "Library",
        variants: [
          { nodeId: "10:2", nodeName: "State=Default" },
          { nodeId: "10:3", nodeName: "State=Hover" },
        ],
      },
      { nodeId: "11:0", nodeName: "Card", type: "COMPONENT", key: "card-key", page: "Library" },
    ],
  });
});

test("covers every page with allPages", async () => {
  const result = await listComponents({ nodeIds: [], params: { allPages: true } });
  expect(result.components.map(({ nodeName, page }) => [nodeName, page])).toEqual([
    ["Button", "Library"],
    ["Card", "Library"],
    ["Icon/Star", "Icons"],
  ]);
});

test("still lists the other pages when one cannot be loaded", async () => {
  const offline = makePage("3:0", "Archive", [], async () => {
    throw new Error("Unable to establish connection to Figma after 10 seconds");
  });
  installFigma([library, offline, icons]);
  const result = await listComponents({ nodeIds: [], params: { allPages: true } });
  expect(result.count).toBe(3);
  expect(result.unreadablePages).toEqual([
    { page: "Archive", error: "Unable to establish connection to Figma after 10 seconds" },
  ]);
});

test("is not available in FigJam", async () => {
  installFigma([library], "figjam");
  await expect(listComponents({ nodeIds: [], params: {} })).rejects.toThrow(
    "list_components is not available in FigJam"
  );
});
