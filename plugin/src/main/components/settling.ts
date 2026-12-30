/**
 * Around 0.3s after a component set is created, Figma sometimes hides its properties from the
 * variants and their instances for 0.6s, or up to 1.5s under load. Meanwhile links read as empty,
 * new ones are refused, and instances list no properties besides the variant ones; then it all
 * comes back. Tools that depend on a set's properties wait this out: 50 tries, 100ms apart.
 * https://forum.figma.com/report-a-problem-6/setcomponentpropertyreferences-fails-could-not-create-a-new-component-property-reference-41211
 */
export const SETTLE_ATTEMPTS = 50;

export const settlePause = () => new Promise((resolve) => setTimeout(resolve, 100));
