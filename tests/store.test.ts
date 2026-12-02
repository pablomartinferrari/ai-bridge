import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FeatureStore, bridgeRoot } from "../src/store.js";
import type { Feature } from "../src/types.js";
import { tempWorkspace } from "./helpers.js";

function sample(workspace: string): Feature {
  return {
    id: "health-check-abcd1234",
    title: "Health check",
    request: "Add GET /health",
    status: "implementing",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:01.000Z",
    round: 1,
    maxRounds: 6,
    workspace,
    analyst: { adapter: "codex", sessionId: "thread-1" },
    implementer: { adapter: "copilot", sessionId: "sess-1" },
    spec: {
      title: "Health check",
      goals: ["Expose GET /health"],
      acceptanceCriteria: ["Returns 200"],
      implementationPlan: ["Add route"],
      risks: [],
    },
    questions: [
      {
        id: "q-1",
        from: "analyst",
        to: "human",
        text: "Public or authenticated?",
        askedAt: "2026-01-01T00:00:00.000Z",
        answer: "Public",
        answeredAt: "2026-01-01T00:00:02.000Z",
      },
    ],
    turns: [
      {
        id: "turn-1",
        at: "2026-01-01T00:00:00.000Z",
        round: 1,
        role: "analyst",
        kind: "analysis",
        prompt: "analyze",
        output: "spec",
      },
    ],
  };
}

describe("FeatureStore", () => {
  it("round-trips JSON, spec, and markdown transcript", async () => {
    const workspace = await tempWorkspace();
    const store = new FeatureStore(bridgeRoot(workspace));
    const feature = sample(workspace);
    await store.save(feature);

    const loaded = await store.load(feature.id);
    expect(loaded).toEqual(feature);

    const listed = await store.list();
    expect(listed.map((item) => item.id)).toEqual([feature.id]);

    const transcript = await readFile(
      join(store.featureDir(feature.id), "transcript.md"),
      "utf8",
    );
    expect(transcript).toContain("# Health check");
    expect(transcript).toContain("Public or authenticated?");
    expect(transcript).toContain("**Answer");
    expect(transcript).toContain("Add GET /health");

    const spec = JSON.parse(
      await readFile(join(store.featureDir(feature.id), "spec.json"), "utf8"),
    );
    expect(spec.acceptanceCriteria).toEqual(["Returns 200"]);
  });

  it("lists nothing when the bridge folder is missing", async () => {
    const workspace = await tempWorkspace();
    const store = new FeatureStore(bridgeRoot(workspace));
    expect(await store.list()).toEqual([]);
  });

  it("throws a clear error for unknown ids", async () => {
    const workspace = await tempWorkspace();
    const store = new FeatureStore(bridgeRoot(workspace));
    await expect(store.load("missing")).rejects.toThrow(/Feature not found/);
  });
});
