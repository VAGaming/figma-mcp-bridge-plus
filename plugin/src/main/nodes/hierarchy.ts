import { requireFigmaDesign } from "../figma/editor";
import { getParentNodeById, getSceneNodeById, supportsChildren } from "../figma/lookup";
import { addOnTop, indexUnderFixed } from "../figma/placement";
import type { OperationInput } from "../registry";

export const reparentNodes = async ({ nodeIds, params }: OperationInput<"reparent_nodes">) => {
  if (nodeIds.length === 0) {
    throw new Error("nodeIds is required for reparent_nodes");
  }
  const parent = await getParentNodeById(params.parentId);
  const moved = [];

  for (const nodeId of nodeIds) {
    const node = await getSceneNodeById(nodeId);
    addOnTop(parent, node);
    moved.push({
      nodeId: node.id,
      nodeName: node.name,
      parentId: node.parent?.id,
    });
  }

  return {
    movedCount: moved.length,
    moved,
  };
};

/** The explicit parent when given, otherwise the one parent every node shares. */
const resolveWrapperParent = async (
  nodes: SceneNode[],
  parentId: string | undefined,
  toolName: string
): Promise<BaseNode & ChildrenMixin> => {
  if (parentId !== undefined) {
    return getParentNodeById(parentId);
  }
  const parents = new Set(nodes.map((n) => n.parent?.id));
  if (parents.size !== 1 || parents.has(undefined)) {
    throw new Error(
      `${toolName} requires all nodes to share a parent, or pass parentId explicitly`
    );
  }
  const sharedParent = nodes[0].parent;
  if (!sharedParent || !supportsChildren(sharedParent)) {
    throw new Error("Shared parent does not support children");
  }
  return sharedParent;
};

export const groupNodes = async ({ nodeIds, params }: OperationInput<"group_nodes">) => {
  if (nodeIds.length === 0) {
    throw new Error("nodeIds is required for group_nodes");
  }

  const nodes = await Promise.all(nodeIds.map((nodeId) => getSceneNodeById(nodeId)));

  const parent = await resolveWrapperParent(nodes, params.parentId, "group_nodes");

  const group = figma.group(nodes, parent, indexUnderFixed(parent, nodes));
  if (params.name !== undefined) {
    group.name = params.name;
  }

  return {
    nodeId: group.id,
    nodeName: group.name,
    parentId: group.parent?.id,
    childIds: group.children.map((c) => c.id),
  };
};

const BOOLEAN_METHODS = {
  UNION: "union",
  SUBTRACT: "subtract",
  INTERSECT: "intersect",
  EXCLUDE: "exclude",
} as const;

/** Copies the fill, stroke and effects of a layer, with their style links. */
const copyLook = async (source: SceneNode, result: BooleanOperationNode): Promise<void> => {
  if ("fills" in source && typeof source.fills !== "symbol") {
    result.fills = source.fills;
    if (typeof source.fillStyleId === "string" && source.fillStyleId !== "") {
      await result.setFillStyleIdAsync(source.fillStyleId);
    }
  }
  if ("strokes" in source) {
    result.strokes = source.strokes;
    result.strokeAlign = source.strokeAlign;
    result.dashPattern = source.dashPattern;
    if (typeof source.strokeWeight !== "symbol") result.strokeWeight = source.strokeWeight;
    if (typeof source.strokeJoin !== "symbol") result.strokeJoin = source.strokeJoin;
    if (source.strokeStyleId !== "") await result.setStrokeStyleIdAsync(source.strokeStyleId);
  }
  if ("effects" in source) {
    result.effects = source.effects;
    if (source.effectStyleId !== "") await result.setEffectStyleIdAsync(source.effectStyleId);
  }
};

export const booleanOperation = async ({
  nodeIds,
  params,
}: OperationInput<"boolean_operation">) => {
  const toolName = "boolean_operation";
  requireFigmaDesign(toolName);
  if (nodeIds.length < 2) {
    throw new Error(`${toolName} requires at least 2 nodeIds`);
  }

  const nodes = await Promise.all(nodeIds.map((nodeId) => getSceneNodeById(nodeId)));
  const parent = await resolveWrapperParent(nodes, params.parentId, toolName);
  const index = indexUnderFixed(parent, nodes);
  const result = figma[BOOLEAN_METHODS[params.operation]](nodes, parent, index);
  // The plugin API leaves the result grey. Figma's own commands use the look of the top layer, or
  // of the lowest one for Subtract: https://help.figma.com/hc/en-us/articles/360039957534
  // Children are in stacking order, lowest first, whatever order the ids came in.
  const { children } = result;
  await copyLook(children[params.operation === "SUBTRACT" ? 0 : children.length - 1], result);
  if (params.name !== undefined) {
    result.name = params.name;
  }

  return {
    nodeId: result.id,
    nodeName: result.name,
    booleanOperation: result.booleanOperation,
    parentId: result.parent?.id,
    childIds: result.children.map((c) => c.id),
  };
};

export const ungroupNode = async ({ nodeIds }: OperationInput<"ungroup_node">) => {
  const nodeId = nodeIds[0];
  if (!nodeId) {
    throw new Error("nodeIds is required for ungroup_node");
  }

  const node = await getSceneNodeById(nodeId);
  if (node.type !== "GROUP" && node.type !== "FRAME") {
    throw new Error(`ungroup_node only works on GROUP or FRAME nodes, got ${node.type}`);
  }

  const parentId = node.parent?.id;
  const orphans = figma.ungroup(node);

  return {
    parentId,
    orphanIds: orphans.map((o) => o.id),
  };
};
