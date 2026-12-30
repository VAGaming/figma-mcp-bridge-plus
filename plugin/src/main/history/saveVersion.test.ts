import { afterEach, beforeEach, expect, test } from "bun:test";
import { saveVersion } from "./saveVersion";

const realSetTimeout = globalThis.setTimeout;
let log: unknown[];
let version: { id: string } | null;

beforeEach(() => {
  log = [];
  version = { id: "42" };
  Object.assign(globalThis, {
    setTimeout: (run: () => void, ms: number) => {
      log.push(ms);
      run();
    },
    figma: {
      saveVersionHistoryAsync: async (...args: unknown[]) => {
        log.push(args);
        return version;
      },
    },
  });
});

afterEach(() => {
  globalThis.setTimeout = realSetTimeout;
  Reflect.deleteProperty(globalThis, "figma");
});

test("save_version lets the latest changes settle, then saves them under the given name", async () => {
  const params = { title: "Before the redesign", description: "All screens approved" };
  expect(await saveVersion({ nodeIds: [], params })).toEqual({
    versionId: "42",
    title: "Before the redesign",
  });
  expect(log).toEqual([1000, ["Before the redesign", "All screens approved"]]);
});

test("save_version says so when Figma saved nothing", async () => {
  version = null;
  await expect(saveVersion({ nodeIds: [], params: { title: "Backup" } })).rejects.toThrow(
    "Figma did not save a version"
  );
});
