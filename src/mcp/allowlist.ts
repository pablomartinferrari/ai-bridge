import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep, win32, posix } from "node:path";

export class PathEscapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PathEscapeError";
  }
}

export interface ProjectEntry {
  id: string;
  name: string;
  path: string;
}

export function normalizeProjectId(id: string): string {
  const cleaned = id.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
  if (!cleaned) throw new Error("Project id must contain letters or numbers");
  return cleaned;
}

/**
 * Resolve `relativePath` inside `root`, rejecting absolute paths, drive letters,
 * UNC paths, null bytes, and `..` traversal.
 */
export function resolveInside(root: string, relativePath: string): string {
  if (typeof relativePath !== "string" || relativePath.trim() === "") {
    throw new PathEscapeError("Path is required");
  }
  if (relativePath.includes("\0")) {
    throw new PathEscapeError("Path contains a null byte");
  }

  const posixForm = relativePath.replace(/\\/g, "/");
  if (
    posix.isAbsolute(posixForm) ||
    win32.isAbsolute(relativePath) ||
    win32.isAbsolute(posixForm) ||
    /^[a-zA-Z]:/.test(relativePath) ||
    posixForm.startsWith("//") ||
    relativePath.startsWith("\\\\")
  ) {
    throw new PathEscapeError("Absolute paths are not allowed");
  }

  const rootResolved = resolve(root);
  const candidate = resolve(rootResolved, posixForm);
  assertInside(rootResolved, candidate);
  return candidate;
}

function assertInside(rootResolved: string, candidate: string): void {
  const rel = relative(rootResolved, candidate);
  if (rel.startsWith("..") || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new PathEscapeError("Path escapes the allowlisted project folder");
  }
}

/**
 * Same as {@link resolveInside}, then `realpath` so a symlink cannot hop
 * outside the allowlisted folder.
 */
export async function resolveInsideReal(root: string, relativePath: string): Promise<string> {
  const candidate = resolveInside(root, relativePath);
  let realRoot: string;
  try {
    realRoot = await realpath(root);
  } catch {
    realRoot = resolve(root);
  }
  try {
    const realCandidate = await realpath(candidate);
    assertInside(realRoot, realCandidate);
    return realCandidate;
  } catch (err) {
    if (err instanceof PathEscapeError) throw err;
    assertInside(realRoot, candidate);
    return candidate;
  }
}

export function findProject(projects: ProjectEntry[], id: string): ProjectEntry {
  const key = id.trim();
  const match = projects.find((p) => p.id === key || p.id === normalizeProjectId(key));
  if (!match) {
    throw new Error(
      `Unknown project "${id}". Allowed: ${projects.map((p) => p.id).join(", ") || "(none)"}`,
    );
  }
  return match;
}

export function parseProjectFlag(value: string): ProjectEntry {
  const split = value.indexOf("=");
  if (split <= 0) {
    throw new Error(`Expected --project id=/absolute/path, got "${value}"`);
  }
  const id = normalizeProjectId(value.slice(0, split));
  const folder = resolve(value.slice(split + 1).trim().replace(/^["']|["']$/g, ""));
  return { id, name: id, path: folder };
}
