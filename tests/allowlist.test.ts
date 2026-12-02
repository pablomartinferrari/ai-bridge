import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PathEscapeError,
  parseProjectFlag,
  resolveInside,
  resolveInsideReal,
} from "../src/mcp/allowlist.js";

describe("resolveInside", () => {
  const root = join("/tmp", "packfiles-root");

  it("resolves a nested relative path", () => {
    expect(resolveInside(root, "src/Program.cs")).toBe(join(root, "src", "Program.cs"));
  });

  it("rejects empty paths", () => {
    expect(() => resolveInside(root, "  ")).toThrow(PathEscapeError);
  });

  it("rejects null bytes", () => {
    expect(() => resolveInside(root, "src/\0secret")).toThrow(/null byte/);
  });

  it("rejects parent traversal", () => {
    expect(() => resolveInside(root, "../secret")).toThrow(PathEscapeError);
    expect(() => resolveInside(root, "src/../../etc/passwd")).toThrow(PathEscapeError);
  });

  it("rejects absolute POSIX and Windows paths", () => {
    expect(() => resolveInside(root, "/etc/passwd")).toThrow(/Absolute/);
    expect(() => resolveInside(root, "C:\\Windows\\System32")).toThrow(/Absolute/);
    expect(() => resolveInside(root, "C:/Windows/System32")).toThrow(/Absolute/);
    expect(() => resolveInside(root, "\\\\server\\share")).toThrow(/Absolute/);
  });
});

describe("resolveInsideReal", () => {
  it("blocks a symlink that hops outside the project", async () => {
    const root = await mkdtemp(join(tmpdir(), "ai-bridge-allow-"));
    const outside = await mkdtemp(join(tmpdir(), "ai-bridge-out-"));
    await writeFile(join(outside, "secret.txt"), "nope\n", "utf8");
    try {
      await symlink(join(outside, "secret.txt"), join(root, "link.txt"));
    } catch {
      return;
    }
    await expect(resolveInsideReal(root, "link.txt")).rejects.toThrow(PathEscapeError);
  });

  it("allows a real file inside the project", async () => {
    const root = await mkdtemp(join(tmpdir(), "ai-bridge-allow-"));
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "src", "a.ts"), "export {}\n", "utf8");
    const resolved = await resolveInsideReal(root, "src/a.ts");
    expect(resolved).toContain("a.ts");
  });
});

describe("parseProjectFlag", () => {
  it("parses id=path", () => {
    const entry = parseProjectFlag("PackFiles=/tmp/packfiles");
    expect(entry.id).toBe("packfiles");
    expect(entry.path).toBe(join("/tmp", "packfiles"));
  });

  it("rejects missing equals", () => {
    expect(() => parseProjectFlag("packfiles")).toThrow(/Expected --project/);
  });
});
