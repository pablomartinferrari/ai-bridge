import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Feature } from "./types.js";
import { renderTranscript } from "./transcript.js";

export const BRIDGE_DIRNAME = ".ai-bridge";

export class FeatureStore {
  constructor(readonly rootDir: string) {}

  featuresDir(): string {
    return join(this.rootDir, "features");
  }

  featureDir(id: string): string {
    return join(this.featuresDir(), id);
  }

  featurePath(id: string): string {
    return join(this.featureDir(id), "feature.json");
  }

  artifactDir(id: string): string {
    return join(this.featureDir(id), "tmp");
  }

  async save(feature: Feature): Promise<void> {
    const dir = this.featureDir(feature.id);
    await mkdir(dir, { recursive: true });
    await mkdir(this.artifactDir(feature.id), { recursive: true });
    const payload = `${JSON.stringify(feature, null, 2)}\n`;
    await writeFile(this.featurePath(feature.id), payload, "utf8");
    if (feature.spec) {
      await writeFile(
        join(dir, "spec.json"),
        `${JSON.stringify(feature.spec, null, 2)}\n`,
        "utf8",
      );
    }
    await writeFile(join(dir, "transcript.md"), renderTranscript(feature), "utf8");
  }

  async load(id: string): Promise<Feature> {
    try {
      const raw = await readFile(this.featurePath(id), "utf8");
      return JSON.parse(raw) as Feature;
    } catch (err) {
      const error = err as NodeJS.ErrnoException;
      if (error.code === "ENOENT") {
        throw new Error(`Feature not found: ${id} (${this.featurePath(id)})`);
      }
      throw err;
    }
  }

  async list(): Promise<Feature[]> {
    try {
      const entries = await readdir(this.featuresDir(), { withFileTypes: true });
      const features: Feature[] = [];
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        try {
          features.push(await this.load(entry.name));
        } catch {
          // skip incomplete feature dirs
        }
      }
      return features.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    } catch (err) {
      const error = err as NodeJS.ErrnoException;
      if (error.code === "ENOENT") return [];
      throw err;
    }
  }
}

export function bridgeRoot(workspace: string): string {
  return join(workspace, BRIDGE_DIRNAME);
}

export async function ensureParent(path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
}
