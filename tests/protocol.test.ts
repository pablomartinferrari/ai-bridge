import { describe, expect, it } from "vitest";
import {
  extractJsonObject,
  extractResumeId,
  parseAnalystTurn,
  parseCodexJsonl,
  parseImplementerTurn,
} from "../src/protocol.js";
import { analysisTurn, copilotDone, copilotQuestions } from "./helpers.js";

describe("extractJsonObject", () => {
  it("reads an ai-bridge fence", () => {
    const parsed = extractJsonObject(copilotDone("done"));
    expect(parsed).toMatchObject({ status: "done", summary: "done" });
  });

  it("reads a json fence", () => {
    const parsed = extractJsonObject('intro\n```json\n{"status":"done","summary":"ok"}\n```\n');
    expect(parsed).toMatchObject({ status: "done" });
  });

  it("reads a raw object", () => {
    const parsed = extractJsonObject('{"status":"need_answers","summary":"q"}');
    expect(parsed).toMatchObject({ status: "need_answers" });
  });

  it("finds the last object in mixed text", () => {
    const parsed = extractJsonObject('noise {not json} {"status":"done","summary":"x"}');
    expect(parsed).toMatchObject({ status: "done", summary: "x" });
  });
});

describe("parseImplementerTurn", () => {
  it("parses a fenced done message", () => {
    const turn = parseImplementerTurn(copilotDone("shipped"));
    expect(turn.status).toBe("done");
    expect(turn.summary).toBe("shipped");
    expect(turn.files_changed).toEqual(["src/health.ts"]);
  });

  it("parses questions", () => {
    const turn = parseImplementerTurn(
      copilotQuestions([{ id: "q-1", to: "analyst", text: "Which router?" }]),
    );
    expect(turn.status).toBe("need_answers");
    expect(turn.questions[0]).toMatchObject({ id: "q-1", to: "analyst" });
  });

  it("falls back to the raw text when JSON is missing", () => {
    const turn = parseImplementerTurn("I edited the files and stopped.");
    expect(turn.status).toBe("done");
    expect(turn.summary).toContain("I edited the files");
  });
});

describe("parseAnalystTurn", () => {
  it("fills defaults for missing fields", () => {
    const turn = parseAnalystTurn({ status: "approved", summary: "ok" });
    expect(turn.kind).toBe("analysis");
    expect(turn.goals).toEqual([]);
    expect(turn.status).toBe("approved");
  });

  it("keeps a full analysis payload", () => {
    const source = analysisTurn();
    expect(parseAnalystTurn(source)).toMatchObject({
      title: source.title,
      acceptance_criteria: source.acceptance_criteria,
    });
  });
});

describe("parseCodexJsonl", () => {
  it("reads thread_id and agent_message", () => {
    const stdout = [
      '{"type":"thread.started","thread_id":"thread-abc"}',
      '{"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"hello"}}',
    ].join("\n");
    expect(parseCodexJsonl(stdout)).toEqual({
      threadId: "thread-abc",
      lastMessage: "hello",
      error: undefined,
    });
  });

  it("accepts assistant_message item type", () => {
    const stdout =
      '{"type":"item.completed","item":{"id":"item_1","type":"assistant_message","text":"hi"}}';
    expect(parseCodexJsonl(stdout).lastMessage).toBe("hi");
  });

  it("captures turn.failed errors", () => {
    const stdout = '{"type":"turn.failed","error":{"message":"boom"}}';
    expect(parseCodexJsonl(stdout).error).toBe("boom");
  });
});

describe("extractResumeId", () => {
  it("parses a Copilot resume hint", () => {
    expect(extractResumeId("Resume with copilot --resume=01234567-89ab-cdef-0123-456789abcdef")).toBe(
      "01234567-89ab-cdef-0123-456789abcdef",
    );
  });
});
