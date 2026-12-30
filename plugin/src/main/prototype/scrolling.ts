import { runBatch } from "../batch";
import { requirePrototypes } from "../figma/editor";
import { getSceneNodeById } from "../figma/lookup";
import { fixedLayers } from "../figma/placement";
import type { OperationInput } from "../registry";

const TOOL = "set_scroll_behavior";

type Scroller = FrameNode | ComponentNode;

const requireScroller = (node: BaseNode | null, problem: string): Scroller => {
  if (node?.type === "INSTANCE" || node?.id.startsWith("I")) {
    throw new Error(
      `${TOOL}: instances take this from their main component; set it on the main component of ${node.id}`
    );
  }
  if (node?.type !== "FRAME" && node?.type !== "COMPONENT") {
    throw new Error(`${TOOL}: ${problem}`);
  }
  return node;
};

const takesRoom = (node: SceneNode) =>
  node.visible && "layoutPositioning" in node && node.layoutPositioning === "AUTO";

/**
 * Figma ignores `fixed` on a layer that is part of the auto layout, so the layer has to leave it.
 * Padding of the same size takes its place; if other layers would still move, everything is put
 * back and the change refused.
 */
const leaveAutoLayout = async (node: SceneNode & LayoutMixin, parent: Scroller) => {
  const flow = parent.children.filter(takesRoom);
  const others = flow.filter((layer) => layer !== node);
  const places = () =>
    [parent, ...others]
      .flatMap(({ x, y, width, height }) => [x, y, width, height])
      .map((value) => Math.round(value * 100))
      .join();
  const before = places();
  const { layoutSizingHorizontal, layoutSizingVertical } = node;

  const vertical = parent.layoutMode === "VERTICAL";
  const [start, end] = vertical
    ? (["paddingTop", "paddingBottom"] as const)
    : (["paddingLeft", "paddingRight"] as const);
  const side = flow[0] === node ? start : end;
  const previous = parent[side];
  // Writing a number unlinks the variable. It is looked up before anything changes, because the
  // lookup can fail and putting everything back needs it.
  const link = parent.boundVariables?.[side];
  const variable = link ? await figma.variables.getVariableByIdAsync(link.id) : null;

  node.layoutPositioning = "ABSOLUTE";
  const leftRoom = flow.includes(node);
  if (leftRoom) {
    const gap = others.length > 0 ? parent.itemSpacing : 0;
    parent[side] = previous + (vertical ? node.height : node.width) + gap;
  }

  if (places() !== before) {
    parent[side] = previous;
    if (variable) parent.setBoundVariable(side, variable);
    node.layoutPositioning = "AUTO";
    Object.assign(node, { layoutSizingHorizontal, layoutSizingVertical });
    throw new Error(
      `${TOOL}: "${node.name}" (${node.id}) cannot stay fixed without moving other layers. Figma only fixes layers outside the auto layout of "${parent.name}", and padding can only keep the place of the first or last layer, without "space between" or wrapping`
    );
  }

  if ("constraints" in node) {
    node.constraints = {
      horizontal: layoutSizingHorizontal === "FILL" ? "STRETCH" : node.constraints.horizontal,
      vertical: layoutSizingVertical === "FILL" ? "STRETCH" : node.constraints.vertical,
    };
  }
  if (!leftRoom) return undefined;
  const unlinked = link && { unlinkedVariable: variable?.name ?? link.id };
  return { [side]: { previous, applied: parent[side], ...unlinked } };
};

const setFixed = async (node: SceneNode, parent: Scroller, fixed: boolean) => {
  const parentPadding =
    parent.layoutMode !== "NONE" &&
    "layoutSizingHorizontal" in node &&
    node.layoutPositioning === "AUTO"
      ? await leaveAutoLayout(node, parent)
      : undefined;
  // A frame's fixed layers are its top ones. Right under them is both the top of the scrolling
  // layers and the next place to become fixed.
  const count = parent.numberOfFixedChildren;
  parent.insertChild(parent.children.length - count, node);
  parent.numberOfFixedChildren = fixed ? count + 1 : count - 1;
  return parentPadding;
};

/** Fixing starts with the top layer and releasing with the lowest, which keeps their order. */
const inStackingOrder = async (nodeIds: string[], fixed: boolean): Promise<string[]> => {
  const places = new Map<string, number>();
  for (const nodeId of nodeIds) {
    const parent = (await figma.getNodeByIdAsync(nodeId))?.parent;
    const siblings =
      parent?.type === "FRAME" || parent?.type === "COMPONENT" ? parent.children : [];
    const place = siblings.findIndex(({ id }) => id === nodeId);
    places.set(nodeId, fixed ? -place : place);
  }
  return [...nodeIds].sort((a, b) => (places.get(a) ?? 0) - (places.get(b) ?? 0));
};

/** Edges on the page. A turned layer's own x and y are not its top-left corner. */
const edges = ({ absoluteBoundingBox: box }: SceneNode) =>
  box && { left: box.x, top: box.y, right: box.x + box.width, bottom: box.y + box.height };

/** Whether `edge` lies past `limit` by a pixel or more; less is rounding. */
const isPast = (edge: number, limit: number) => edge - limit >= 1;

/**
 * A fixed layer never scrolls into view, so it has to lie inside the frame. It also keeps its
 * distance to the edge it is pinned to: the top, unless someone chose otherwise. A bottom bar
 * pinned to the top never shows on a device shorter than the frame.
 */
const keepInView = (node: SceneNode, parent: Scroller): string | undefined => {
  const layer = edges(node);
  const frame = edges(parent);
  if (!layer || !frame) return undefined;
  if (isPast(layer.right, frame.right)) {
    node.x -= Math.max(0, Math.min(layer.right - frame.right, layer.left - frame.left));
  }
  if (isPast(layer.bottom, frame.bottom)) {
    node.y -= Math.max(0, Math.min(layer.bottom - frame.bottom, layer.top - frame.top));
  }

  if (layer.top + layer.bottom <= frame.top + frame.bottom) return undefined;
  if (!("constraints" in node)) {
    return `"${node.name}" is a ${node.type}, so pin the layers inside it: set their vertical constraint to MAX with set_node_constraints, or they drop out of view on a device shorter than "${parent.name}".`;
  }
  if (node.constraints.vertical === "MIN") {
    node.constraints = { ...node.constraints, vertical: "MAX" };
  }
  return undefined;
};

/** Which ways the frame can scroll: its scrolling layers have to reach past that edge. */
const scrollWays = (frame: Scroller) => {
  const { children, numberOfFixedChildren, overflowDirection: way } = frame;
  const inside = edges(frame);
  const layers = children
    .slice(0, children.length - numberOfFixedChildren)
    .map((node) => (node.visible ? edges(node) : null));
  const reaches = (edge: "right" | "bottom") =>
    layers.some((layer) => layer && inside && isPast(layer[edge], inside[edge]));
  return {
    sideways: (way === "HORIZONTAL" || way === "BOTH") && reaches("right"),
    down: (way === "VERTICAL" || way === "BOTH") && reaches("bottom"),
  };
};

/** A frame scrolls to the end of its layers, padding excluded, so a bottom bar hides that end. */
const coveredEnd = (frame: Scroller, fixed: readonly SceneNode[]): string | undefined => {
  const inside = edges(frame);
  if (!inside || !scrollWays(frame).down) return undefined;
  for (const node of fixed) {
    const layer = node.visible ? edges(node) : null;
    if (!layer || isPast(inside.bottom, layer.bottom) || node.width < frame.width / 2) continue;
    const height = Math.round(inside.bottom - layer.top);
    return `At the end of the scroll, the last ${height} px of "${frame.name}" stay behind "${node.name}". If they show anything, add an empty layer that tall after them; padding on "${frame.name}" does not make it scroll further.`;
  }
  return undefined;
};

export const setScrollBehavior = async ({
  nodeIds,
  params,
}: OperationInput<"set_scroll_behavior">) => {
  requirePrototypes(TOOL);
  const { overflow, fixed } = params;
  const ids = fixed === undefined ? nodeIds : await inStackingOrder(nodeIds, fixed);

  return runBatch(TOOL, ids, async (nodeId) => {
    const node = await getSceneNodeById(nodeId);
    // Both are checked before anything changes.
    const frame =
      overflow &&
      requireScroller(node, `overflow needs a frame or component, but ${nodeId} is a ${node.type}`);
    const parent =
      fixed === undefined
        ? undefined
        : requireScroller(
            node.parent,
            `fixed needs a layer directly inside a frame or component, but the parent of ${nodeId} is a ${node.parent?.type}`
          );
    const read = () => ({
      ...(frame && { overflow: frame.overflowDirection }),
      ...(parent && { fixed: fixedLayers(parent).includes(node), x: node.x, y: node.y }),
      ...(parent && "constraints" in node && { constraints: { ...node.constraints } }),
    });

    const previous = read();
    const notes: Array<string | undefined> = [];
    let parentPadding: Awaited<ReturnType<typeof setFixed>>;
    if (parent && fixed !== undefined) {
      if (previous.fixed !== fixed) parentPadding = await setFixed(node, parent, fixed);
      if (fixed) notes.push(keepInView(node, parent), coveredEnd(parent, [node]));
    }
    if (frame && overflow) {
      frame.overflowDirection = overflow;
      const { sideways, down } = scrollWays(frame);
      if (overflow !== "NONE" && !sideways && !down) {
        notes.push(
          `Nothing scrolls yet: everything in "${frame.name}" fits inside it (${frame.width} x ${frame.height}), and its content has to be larger. A top-level screen taller than the device scrolls without this setting.`
        );
      }
      notes.push(coveredEnd(frame, fixedLayers(frame)));
    }

    const applied = read();
    if (applied.overflow !== overflow || applied.fixed !== fixed) {
      throw new Error(`${TOOL}: Figma did not confirm the change on ${nodeId}`);
    }
    const said = notes.filter((note) => note !== undefined);
    return {
      nodeId: node.id,
      nodeName: node.name,
      previous,
      applied,
      ...(parentPadding && { parentPadding }),
      ...(said.length > 0 && { notes: said }),
      verified: true,
    };
  });
};
