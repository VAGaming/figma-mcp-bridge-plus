import { runBatch } from "../batch";
import { requireFigmaDesign } from "../figma/editor";
import { getSceneNodeById } from "../figma/lookup";
import { requireConfirm } from "../params";
import type { OperationInput } from "../registry";
import { serializePropertyDefinitions } from "./serialize";

type AuthoredPropertyType = Extract<
  ComponentPropertyType,
  "TEXT" | "BOOLEAN" | "INSTANCE_SWAP" | "VARIANT"
>;
type BindablePropertyType = Exclude<AuthoredPropertyType, "VARIANT">;
type ReferenceField = keyof NonNullable<SceneNode["componentPropertyReferences"]>;
type PropertyOwner = ComponentNode | ComponentSetNode;

const AUTHORED_TYPES: readonly AuthoredPropertyType[] = [
  "TEXT",
  "BOOLEAN",
  "INSTANCE_SWAP",
  "VARIANT",
];

/** The layer field each property type drives through `componentPropertyReferences`. */
const REFERENCE_FIELDS: Record<BindablePropertyType, ReferenceField> = {
  TEXT: "characters",
  BOOLEAN: "visible",
  INSTANCE_SWAP: "mainComponent",
};

const isAuthoredType = (value: unknown): value is AuthoredPropertyType =>
  AUTHORED_TYPES.some((type) => type === value);

const isBindableType = (type: ComponentPropertyType): type is BindablePropertyType =>
  type in REFERENCE_FIELDS;

/** Non-variant property keys carry a unique `#id` suffix, e.g. `Label#12:3`. */
const displayName = (key: string) => key.replace(/#\d+:\d+$/, "");

/** Finds a property key by full key or display name. */
export const resolvePropertyKey = (
  keys: readonly string[],
  ref: string,
  toolName: string,
  owner: string
) => {
  if (keys.includes(ref)) return ref;
  const matches = keys.filter((key) => displayName(key) === ref);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new Error(
      `${toolName}: property name "${ref}" is ambiguous on ${owner}; pass one of these keys instead: ${matches.join(", ")}`
    );
  }
  throw new Error(
    `${toolName}: ${owner} has no property "${ref}". Properties: ${keys.join(", ") || "none"}`
  );
};

const getPropertyOwner = async (nodeIds: string[], toolName: string): Promise<PropertyOwner> => {
  const componentId = nodeIds[0];
  if (!componentId) {
    throw new Error(`componentId is required for ${toolName}`);
  }
  const node = await getSceneNodeById(componentId);
  if (node.type === "COMPONENT_SET") return node;
  if (node.type === "COMPONENT") {
    if (node.parent?.type === "COMPONENT_SET") {
      throw new Error(
        `${toolName}: ${node.id} is a variant of "${node.parent.name}"; component properties live on the component set, so pass ${node.parent.id}`
      );
    }
    return node;
  }
  const hint =
    node.type === "INSTANCE" ? " Use set_instance_properties to change an instance." : "";
  throw new Error(
    `${toolName}: ${componentId} is a ${node.type}; pass a COMPONENT or COMPONENT_SET id.${hint}`
  );
};

const describeOwner = (owner: PropertyOwner) => `"${owner.name}" (${owner.id})`;

const requireComponentNode = async (value: unknown, field: string, toolName: string) => {
  if (typeof value !== "string") {
    throw new Error(`${toolName}: ${field} must be a component id`);
  }
  const node = await figma.getNodeByIdAsync(value);
  if (node?.type !== "COMPONENT" && node?.type !== "COMPONENT_SET") {
    throw new Error(
      `${toolName}: ${field} ${value} is ${node ? `a ${node.type}` : "not found"}; INSTANCE_SWAP needs a COMPONENT or COMPONENT_SET id`
    );
  }
  return node;
};

const readDefaultValue = async (
  type: AuthoredPropertyType,
  value: unknown,
  toolName: string
): Promise<string | boolean> => {
  switch (type) {
    case "BOOLEAN":
      if (typeof value !== "boolean") {
        throw new Error(`${toolName}: defaultValue must be a boolean for a BOOLEAN property`);
      }
      return value;
    case "TEXT":
    case "VARIANT":
      if (typeof value !== "string") {
        throw new Error(`${toolName}: defaultValue must be a string for a ${type} property`);
      }
      return value;
    case "INSTANCE_SWAP": {
      const component = await requireComponentNode(value, "defaultValue", toolName);
      if (component.type !== "COMPONENT") {
        throw new Error(
          `${toolName}: defaultValue must be a COMPONENT id; ${component.id} is a component set, so pick one of its variants`
        );
      }
      return component.id;
    }
  }
};

const readPreferredValues = async (
  ids: string[],
  toolName: string
): Promise<InstanceSwapPreferredValue[]> =>
  Promise.all(
    ids.map(async (id) => {
      const node = await requireComponentNode(id, "preferredValues entry", toolName);
      return { type: node.type, key: node.key };
    })
  );

const isInside = (node: BaseNode, owner: PropertyOwner) => {
  for (let ancestor = node.parent; ancestor; ancestor = ancestor.parent) {
    if (ancestor.id === owner.id) return true;
  }
  return false;
};

/** `label` names the layer in errors, e.g. `bindTo 1:2`. */
const requireBindableLayer = (
  node: SceneNode,
  type: BindablePropertyType,
  label: string,
  toolName: string
) => {
  if (type === "TEXT" && node.type !== "TEXT") {
    throw new Error(
      `${toolName}: a TEXT property drives text content, but ${label} is a ${node.type}`
    );
  }
  if (type === "INSTANCE_SWAP" && node.type !== "INSTANCE") {
    throw new Error(
      `${toolName}: an INSTANCE_SWAP property swaps an instance, but ${label} is a ${node.type}. Make the icon a component with create_component_from_node while it is outside any component, place it with create_instance, and bind that instance.`
    );
  }
};

const resolveBindTargets = async (
  ids: string[] | undefined,
  type: AuthoredPropertyType,
  owner: PropertyOwner,
  toolName: string
) => {
  if (ids === undefined) return [];
  if (type === "VARIANT") {
    throw new Error(`${toolName}: bindTo is not supported for VARIANT properties`);
  }
  const field = REFERENCE_FIELDS[type];
  return Promise.all(
    ids.map(async (id) => {
      const node = await getSceneNodeById(id);
      if (!isInside(node, owner)) {
        throw new Error(`${toolName}: bindTo ${id} is not a layer inside ${describeOwner(owner)}`);
      }
      requireBindableLayer(node, type, `bindTo ${id}`, toolName);
      return { node, field };
    })
  );
};

/**
 * Links `field` to a property, or unlinks it when `key` is null; other fields keep their links.
 * Returns the previous key.
 */
const writeReference = (node: SceneNode, field: ReferenceField, key: string | null) => {
  const { [field]: previous = null, ...references } = { ...node.componentPropertyReferences };
  // Nothing visible to unlink also ends here: writing could erase links Figma is hiding (below).
  if (previous === key) return previous;
  node.componentPropertyReferences = key === null ? references : { ...references, [field]: key };
  if ((node.componentPropertyReferences?.[field] ?? null) !== key) {
    throw new Error(`Figma did not confirm the ${field} reference on ${node.id}`);
  }
  return previous;
};

const LINK_ATTEMPTS = 50;
const LINK_RETRY_MS = 100;

/**
 * Around 0.3s after a component set is created, Figma sometimes hides its properties from the
 * variants for 0.6s, or up to 1.5s under load: their links read as empty and new ones are
 * refused. Waits that out.
 * https://forum.figma.com/report-a-problem-6/setcomponentpropertyreferences-fails-could-not-create-a-new-component-property-reference-41211
 */
const linkWhenReady = async (node: SceneNode, field: ReferenceField, key: string | null) => {
  for (let attempt = 1; ; attempt++) {
    try {
      return writeReference(node, field, key);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const settling = message.includes("Could not create a new component property reference");
      if (!settling || attempt === LINK_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, LINK_RETRY_MS));
    }
  }
};

const bindLayer = async (node: SceneNode, field: ReferenceField, key: string) => {
  await linkWhenReady(node, field, key);
  return { nodeId: node.id, nodeName: node.name, field };
};

const definitionOf = (owner: PropertyOwner, key: string) =>
  serializePropertyDefinitions(owner.componentPropertyDefinitions)?.[key];

export const addComponentProperty = async ({
  nodeIds,
  params,
}: OperationInput<"add_component_property">) => {
  const toolName = "add_component_property";
  requireFigmaDesign(toolName);
  const owner = await getPropertyOwner(nodeIds, toolName);
  const { name, type } = params;
  if (type === "VARIANT" && owner.type !== "COMPONENT_SET") {
    throw new Error(
      `${toolName}: VARIANT properties need a component set. Use create_variant_matrix or combine_as_variants to turn ${describeOwner(owner)} into one.`
    );
  }
  const defaultValue = await readDefaultValue(type, params.defaultValue, toolName);
  if (params.preferredValues !== undefined && type !== "INSTANCE_SWAP") {
    throw new Error(`${toolName}: preferredValues is only supported for INSTANCE_SWAP properties`);
  }
  const preferredValues =
    params.preferredValues === undefined
      ? undefined
      : await readPreferredValues(params.preferredValues, toolName);
  const targets = await resolveBindTargets(params.bindTo, type, owner, toolName);

  const key = owner.addComponentProperty(
    name,
    type,
    defaultValue,
    preferredValues ? { preferredValues } : undefined
  );
  try {
    const boundLayers = [];
    for (const { node, field } of targets) boundLayers.push(await bindLayer(node, field, key));
    return {
      componentId: owner.id,
      componentName: owner.name,
      propertyKey: key,
      name,
      type,
      definition: definitionOf(owner, key),
      boundLayers,
    };
  } catch (error) {
    if (type !== "VARIANT") owner.deleteComponentProperty(key);
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${toolName}: could not bind "${name}", so it was removed again: ${message}`);
  }
};

export const editComponentProperty = async ({
  nodeIds,
  params,
}: OperationInput<"edit_component_property">) => {
  const toolName = "edit_component_property";
  requireFigmaDesign(toolName);
  const owner = await getPropertyOwner(nodeIds, toolName);
  const definitions = owner.componentPropertyDefinitions;
  const key = resolvePropertyKey(
    Object.keys(definitions),
    params.property,
    toolName,
    describeOwner(owner)
  );
  const { type } = definitions[key];
  if (!isAuthoredType(type)) {
    throw new Error(`${toolName}: ${type} properties are not supported`);
  }

  const update: {
    name?: string;
    defaultValue?: string | boolean;
    preferredValues?: InstanceSwapPreferredValue[];
  } = {};
  if (params.name !== undefined) update.name = params.name;
  if (params.defaultValue !== undefined) {
    if (type === "VARIANT") {
      throw new Error(
        `${toolName}: Figma cannot change the default of a VARIANT property; it comes from the set's top-left variant`
      );
    }
    update.defaultValue = await readDefaultValue(type, params.defaultValue, toolName);
  }
  if (params.preferredValues !== undefined) {
    if (type !== "INSTANCE_SWAP") {
      throw new Error(
        `${toolName}: preferredValues is only supported for INSTANCE_SWAP properties`
      );
    }
    update.preferredValues = await readPreferredValues(params.preferredValues, toolName);
  }

  const previous = definitionOf(owner, key);
  const newKey = owner.editComponentProperty(key, update);
  return {
    componentId: owner.id,
    componentName: owner.name,
    previousKey: key,
    propertyKey: newKey,
    previous,
    definition: definitionOf(owner, newKey),
  };
};

export const deleteComponentProperty = async ({
  nodeIds,
  params,
}: OperationInput<"delete_component_property">) => {
  const toolName = "delete_component_property";
  requireFigmaDesign(toolName);
  requireConfirm(params, toolName);
  const owner = await getPropertyOwner(nodeIds, toolName);
  const definitions = owner.componentPropertyDefinitions;
  const key = resolvePropertyKey(
    Object.keys(definitions),
    params.property,
    toolName,
    describeOwner(owner)
  );
  const { type } = definitions[key];
  if (type === "VARIANT") {
    throw new Error(
      `${toolName}: Figma cannot delete VARIANT properties; rename or delete the variants that use "${key}" instead`
    );
  }
  owner.deleteComponentProperty(key);
  return { componentId: owner.id, componentName: owner.name, deletedKey: key, type };
};

/** Where a layer's properties are defined: the component set for a layer inside a variant. */
const findPropertyOwner = (layer: SceneNode): PropertyOwner | null => {
  for (let ancestor = layer.parent; ancestor; ancestor = ancestor.parent) {
    if (ancestor.type === "COMPONENT_SET") return ancestor;
    if (ancestor.type === "COMPONENT" && ancestor.parent?.type !== "COMPONENT_SET") return ancestor;
  }
  return null;
};

export const bindComponentProperty = async ({
  nodeIds,
  params,
}: OperationInput<"bind_component_property">) => {
  const toolName = "bind_component_property";
  requireFigmaDesign(toolName);
  const { field, property } = params;

  const resolveKey = (node: SceneNode, owner: PropertyOwner, ref: string) => {
    const definitions = owner.componentPropertyDefinitions;
    const key = resolvePropertyKey(Object.keys(definitions), ref, toolName, describeOwner(owner));
    const { type } = definitions[key];
    if (!isBindableType(type)) {
      throw new Error(`${toolName}: "${key}" is a ${type} property, which cannot drive a layer`);
    }
    if (REFERENCE_FIELDS[type] !== field) {
      throw new Error(
        `${toolName}: "${key}" is a ${type} property, which drives ${REFERENCE_FIELDS[type]}, not ${field}`
      );
    }
    requireBindableLayer(node, type, node.id, toolName);
    return key;
  };

  return runBatch(toolName, nodeIds, async (nodeId) => {
    const node = await getSceneNodeById(nodeId);
    const owner = findPropertyOwner(node);
    if (!owner) {
      throw new Error(`${toolName}: ${nodeId} is not inside a component`);
    }
    const propertyKey = property === null ? null : resolveKey(node, owner, property);
    const previousKey = await linkWhenReady(node, field, propertyKey);
    return {
      nodeId: node.id,
      nodeName: node.name,
      componentId: owner.id,
      field,
      previousKey,
      propertyKey,
    };
  });
};
