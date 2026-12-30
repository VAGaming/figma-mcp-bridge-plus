import type { OperationInput } from "../registry";

/** Figma can leave changes from the last moments out of a version, and its docs advise this wait. */
const SETTLE_MS = 1000;

export const saveVersion = async ({ params }: OperationInput<"save_version">) => {
  const { title, description } = params;
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  // Documented to resolve to null when no version was saved, although the types leave that out.
  const version: { id: string } | null = await figma.saveVersionHistoryAsync(title, description);
  if (!version) throw new Error("save_version: Figma did not save a version");
  return { versionId: version.id, title };
};
