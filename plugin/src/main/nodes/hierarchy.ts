import { requireFigmaDesign } from "../figma/editor";
import { getParentNodeById, getSceneNodeById, supportsChildren } from "../figma/lookup";
import type { OperationInput } from "../registry";

export const reparentNodes = async ({ nodeIds, params }: OperationInput<"reparent_nodes">) => {
  if (nodeIds.length === 0) {
    throw new Error("nodeIds is required for reparent_nodes");
  }
  const parent = await getParentNodeById(params.parentId);
  const moved = [];

  for (const nodeId of nodeIds) {
    const node = await getSceneNodeById(nodeId);
    parent.appendChild(node);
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

  const group = figma.group(nodes, parent);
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
  const result = figma[BOOLEAN_METHODS[params.operation]](nodes, parent);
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
