import { randomUUID } from "node:crypto";

export function slugify(text: string, maxLength = 40): string {
  const slug = text
    .toLowerCase()
    .replace(/['"]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/g, "");
  return slug || "feature";
}

export function newFeatureId(request: string): string {
  return `${slugify(request)}-${randomUUID().slice(0, 8)}`;
}

export function newTurnId(): string {
  return `turn-${randomUUID().slice(0, 8)}`;
}

export function newQuestionId(index: number): string {
  return `q-${index + 1}-${randomUUID().slice(0, 4)}`;
}

export function newSessionId(): string {
  return randomUUID();
}
