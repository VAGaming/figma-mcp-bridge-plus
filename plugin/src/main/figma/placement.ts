import { getParentNodeById } from "./lookup";

export const positionNode = (node: SceneNode, x: unknown, y: unknown): void => {
  if ("x" in node && typeof x === "number") {
    node.x = x;
  }
  if ("y" in node && typeof y === "number") {
    node.y = y;
  }
};

export const resizeNodeIfSupported = (node: SceneNode, width: unknown, height: unknown): void => {
  if (typeof width !== "number" && typeof height !== "number") {
    return;
  }
  if (!("resize" in node) || typeof node.resize !== "function") {
    throw new Error(`Node does not support resizing: ${node.id}`);
  }
  const nextWidth = typeof width === "number" ? width : node.width;
  const nextHeight = typeof height === "number" ? height : node.height;
  node.resize(nextWidth, nextHeight);
};

/**
 * Moves a fresh `copy` of `source` into the source's parent, right after it, as Figma's
 * Duplicate does. `clone()` alone parents the copy under `figma.currentPage`, so its local
 * x/y would be read in page coordinates:
 * https://developers.figma.com/docs/plugins/api/properties/nodes-clone/
 * Removes the copy when the parent rejects it (for example a layer inside an instance).
 */
export const placeAfterSource = (source: SceneNode, copy: SceneNode, toolName: string): void => {
  const parent = source.parent;
  if (!parent) return;
  try {
    parent.insertChild(parent.children.indexOf(source) + 1, copy);
  } catch (error) {
    copy.remove();
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${toolName}: cannot place a copy of ${source.id} next to it in ${parent.id} (${parent.type}): ${reason}`
    );
  }
};

/** How many layers of `node` stay in place while a prototype scrolls. */
export const fixedCount = (node: BaseNode | null): number =>
  node !== null && "numberOfFixedChildren" in node ? node.numberOfFixedChildren : 0;

/** Those layers: always the top ones. */
export const fixedLayers = (parent: BaseNode & ChildrenMixin): readonly SceneNode[] => {
  const children: readonly SceneNode[] = parent.children;
  return children.slice(children.length - fixedCount(parent));
};

/**
 * Where `nodes` go to be on top of `parent` but under its fixed layers; undefined is the very top.
 * Above a fixed layer Figma fixes the new one too, or, in auto layout, lets go of the fixed ones.
 */
export const indexUnderFixed = (
  parent: BaseNode & ChildrenMixin,
  nodes: readonly SceneNode[]
): number | undefined => {
  if (fixedCount(parent) === 0) return undefined;
  const fixed = fixedLayers(parent);
  if (nodes.every((node) => fixed.includes(node))) return undefined;
  return parent.children.length - fixed.length;
};

export const addOnTop = (parent: BaseNode & ChildrenMixin, node: SceneNode): void => {
  const index = indexUnderFixed(parent, [node]);
  if (index === undefined) parent.appendChild(node);
  else parent.insertChild(index, node);
};

export const appendToParentIfProvided = async (
  node: SceneNode,
  parentId: unknown
): Promise<void> => {
  if (typeof parentId !== "string") {
    return;
  }
  addOnTop(await getParentNodeById(parentId), node);
};
