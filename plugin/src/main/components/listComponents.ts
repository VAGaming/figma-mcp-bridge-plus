import { isFigJam } from "../figma/editor";
import type { OperationInput } from "../registry";

const describeComponent = (node: ComponentNode | ComponentSetNode, page: PageNode) => ({
  nodeId: node.id,
  nodeName: node.name,
  type: node.type,
  key: node.key,
  page: page.name,
  ...(node.type === "COMPONENT_SET"
    ? { variants: node.children.map(({ id, name }) => ({ nodeId: id, nodeName: name })) }
    : {}),
});

/** Local components and component sets on the current page, or on every page with `allPages`. */
export const listComponents = async ({ params }: OperationInput<"list_components">) => {
  if (isFigJam()) {
    throw new Error("list_components is not available in FigJam");
  }

  const pages = params.allPages ? figma.root.children : [figma.currentPage];
  const components: ReturnType<typeof describeComponent>[] = [];
  const unreadablePages: Array<{ page: string; error: string }> = [];
  for (const page of pages) {
    // One page Figma cannot load must not hide the components on the others.
    try {
      await page.loadAsync();
      components.push(
        ...page
          .findAllWithCriteria({ types: ["COMPONENT", "COMPONENT_SET"] })
          .filter((node) => node.parent?.type !== "COMPONENT_SET")
          .map((node) => describeComponent(node, page))
      );
    } catch (error) {
      unreadablePages.push({
        page: page.name,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    count: components.length,
    components,
    ...(unreadablePages.length > 0 ? { unreadablePages } : {}),
  };
};
