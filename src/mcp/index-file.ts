import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface FeatureIndexEntry {
  projectId: string;
  workspace: string;
}

export interface FeatureIndex {
  features: Record<string, FeatureIndexEntry>;
}

export class FeatureIndexStore {
  constructor(private readonly configDir: string) {}

  path(): string {
    return join(this.configDir, "feature-index.json");
  }

  async load(): Promise<FeatureIndex> {
    try {
      const raw = await readFile(this.path(), "utf8");
      const parsed = JSON.parse(raw) as FeatureIndex;
      return { features: parsed.features ?? {} };
    } catch (err) {
      const error = err as NodeJS.ErrnoException;
      if (error.code === "ENOENT") return { features: {} };
      throw err;
    }
  }

  async remember(featureId: string, entry: FeatureIndexEntry): Promise<void> {
    const index = await this.load();
    index.features[featureId] = entry;
    await mkdir(dirname(this.path()), { recursive: true });
    await writeFile(this.path(), `${JSON.stringify(index, null, 2)}\n`, "utf8");
  }
}
