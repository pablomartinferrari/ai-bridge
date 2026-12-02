import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import { resolveInsideReal } from "./allowlist.js";

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".ai-bridge",
  ".next",
  ".nuxt",
  "out",
  "bin",
  "obj",
  "vendor",
  ".venv",
  "venv",
  "__pycache__",
]);

const TEXT_EXT = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".md",
  ".txt",
  ".yml",
  ".yaml",
  ".toml",
  ".cs",
  ".fs",
  ".vb",
  ".py",
  ".go",
  ".rs",
  ".java",
  ".kt",
  ".css",
  ".scss",
  ".html",
  ".xml",
  ".sql",
  ".ps1",
  ".psm1",
  ".sh",
  ".bat",
  ".cmd",
  ".gitignore",
]);

export interface SearchHit {
  path: string;
  line: number;
  text: string;
}

export async function searchCode(
  root: string,
  query: string,
  options: { glob?: string; maxHits?: number; maxFiles?: number } = {},
): Promise<SearchHit[]> {
  const needle = query.trim();
  if (!needle) return [];
  const maxHits = options.maxHits ?? 40;
  const maxFiles = options.maxFiles ?? 400;
  const hits: SearchHit[] = [];
  let filesVisited = 0;
  const glob = options.glob?.replace(/^\*\//, "").toLowerCase();

  async function walk(dir: string): Promise<void> {
    if (hits.length >= maxHits || filesVisited >= maxFiles) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (hits.length >= maxHits || filesVisited >= maxFiles) return;
      if (entry.name.startsWith(".") && entry.name !== ".github" && entry.name !== ".gitignore") {
        if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
        if (entry.isDirectory() && entry.name !== ".github") continue;
      }
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        await walk(full);
        continue;
      }
      if (glob && !entry.name.toLowerCase().includes(glob) && !full.toLowerCase().includes(glob)) {
        continue;
      }
      const ext = extname(entry.name).toLowerCase();
      if (ext && !TEXT_EXT.has(ext) && entry.name !== "Dockerfile") continue;
      filesVisited += 1;
      let content: string;
      try {
        const info = await stat(full);
        if (info.size > 256_000) continue;
        content = await readFile(full, "utf8");
      } catch {
        continue;
      }
      const rel = relative(root, full).replace(/\\/g, "/");
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        if (lines[i]!.toLowerCase().includes(needle.toLowerCase())) {
          hits.push({ path: rel, line: i + 1, text: lines[i]!.trim().slice(0, 240) });
          if (hits.length >= maxHits) return;
        }
      }
    }
  }

  const start = await resolveInsideReal(root, ".");
  await walk(start);
  return hits;
}

export async function listTopLevel(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  return entries
    .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
    .sort((a, b) => a.localeCompare(b));
}

export async function readProjectFile(
  root: string,
  relativePath: string,
  options: { offset?: number; limit?: number } = {},
): Promise<{ path: string; content: string; truncated: boolean; totalLines: number }> {
  const full = await resolveInsideReal(root, relativePath);
  const raw = await readFile(full, "utf8");
  const lines = raw.split(/\r?\n/);
  const offset = Math.max(1, options.offset ?? 1);
  const limit = Math.min(400, Math.max(1, options.limit ?? 200));
  const slice = lines.slice(offset - 1, offset - 1 + limit);
  const truncated = offset - 1 + slice.length < lines.length || raw.length > 200_000;
  return {
    path: relativePath.replace(/\\/g, "/"),
    content: slice.join("\n").slice(0, 80_000),
    truncated,
    totalLines: lines.length,
  };
}
