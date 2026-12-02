import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ChatGptBridge, toolErrorMessage } from "./bridge.js";

export const SERVER_INSTRUCTIONS = [
  "You are the feature analyst/architect. Copilot CLI on the user's machine implements.",
  "1) list_projects 2) get_project_overview / search_code / read_file (read-only) to inspect.",
  "3) start_feature with testable acceptance_criteria — Copilot runs in the background.",
  "4) Poll get_feature_status. Use get_pending_questions and answer_question.",
  "5) Review with get_diff; send_followup or approve_feature. Do not write application code yourself.",
].join(" ");

export function createMcpServer(bridge: ChatGptBridge): McpServer {
  const server = new McpServer(
    {
      name: "ai-bridge",
      version: "0.2.0",
    },
    { instructions: SERVER_INSTRUCTIONS },
  );

  const text = (value: unknown) => ({
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
  });
  const fail = (err: unknown) => ({
    content: [{ type: "text" as const, text: toolErrorMessage(err) }],
    isError: true as const,
  });

  server.registerTool(
    "list_projects",
    {
      title: "List projects",
      description:
        "List allowlisted local folders this connector may inspect. Use this first. Read-only.",
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
    },
    async () => {
      try {
        return text(await bridge.logged("list_projects", {}, () => bridge.listProjects()));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "get_project_overview",
    {
      title: "Project overview",
      description:
        "Use this when you need the top-level layout and README of an allowlisted project. Read-only.",
      inputSchema: z.object({
        project: z.string().describe("Project id from list_projects"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
    },
    async ({ project }) => {
      try {
        return text(
          await bridge.logged("get_project_overview", { project }, () =>
            bridge.getProjectOverview(project),
          ),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "read_file",
    {
      title: "Read file",
      description:
        "Read a text file inside an allowlisted project. Paths are relative; traversal is rejected. Read-only.",
      inputSchema: z.object({
        project: z.string().describe("Project id from list_projects"),
        path: z.string().describe("Path relative to the project root, e.g. src/Program.cs"),
        offset: z.number().int().min(1).optional().describe("1-based start line"),
        limit: z.number().int().min(1).max(400).optional().describe("Max lines to return"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
    },
    async ({ project, path, offset, limit }) => {
      try {
        return text(
          await bridge.logged("read_file", { project, path, offset, limit }, () =>
            bridge.readFile(project, path, offset, limit),
          ),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "search_code",
    {
      title: "Search code",
      description:
        "Search file contents in an allowlisted project (no shell). Use this when locating symbols or strings. Read-only.",
      inputSchema: z.object({
        project: z.string(),
        query: z.string().describe("Case-insensitive substring to find"),
        glob: z.string().optional().describe("Optional filename fragment, e.g. .cs or Program"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
    },
    async ({ project, query, glob }) => {
      try {
        return text(
          await bridge.logged("search_code", { project, query, glob }, () =>
            bridge.searchCode(project, query, glob),
          ),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "list_features",
    {
      title: "List features",
      description: "List ai-bridge features across allowlisted projects. Read-only.",
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
    },
    async () => {
      try {
        return text(await bridge.logged("list_features", {}, () => bridge.listFeatures()));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "start_feature",
    {
      title: "Start feature (Copilot)",
      description:
        "Use this when the spec is ready. Hands ChatGPT's spec to Copilot CLI in the project. Returns immediately; Copilot runs in the background. Poll get_feature_status. This is a write action (Copilot may edit the repo).",
      inputSchema: z.object({
        project: z.string(),
        title: z.string().describe("Short feature title"),
        request: z.string().optional().describe("Natural-language request / context"),
        goals: z.array(z.string()).optional(),
        acceptance_criteria: z
          .array(z.string())
          .min(1)
          .describe("Testable acceptance criteria Copilot must meet"),
        implementation_plan: z.array(z.string()).optional(),
        risks: z.array(z.string()).optional(),
        extra_instructions: z.string().optional(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
        idempotentHint: false,
      },
    },
    async (args) => {
      try {
        return text(await bridge.logged("start_feature", args, () => bridge.startFeature(args)));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "get_feature_status",
    {
      title: "Feature status",
      description:
        "Poll Copilot progress for a feature. Use this after start_feature, answer_question, or send_followup. Read-only.",
      inputSchema: z.object({ feature_id: z.string() }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
    },
    async ({ feature_id }) => {
      try {
        return text(
          await bridge.logged("get_feature_status", { feature_id }, () =>
            bridge.getFeatureStatus(feature_id),
          ),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "get_pending_questions",
    {
      title: "Pending questions",
      description:
        "Questions Copilot asked the analyst (you) or a human. Answer them with answer_question. Read-only.",
      inputSchema: z.object({ feature_id: z.string() }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
    },
    async ({ feature_id }) => {
      try {
        return text(
          await bridge.logged("get_pending_questions", { feature_id }, () =>
            bridge.getPendingQuestions(feature_id),
          ),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "answer_question",
    {
      title: "Answer a question",
      description:
        "Answer a Copilot question, then resume Copilot in the background. Write action.",
      inputSchema: z.object({
        feature_id: z.string(),
        question_id: z.string(),
        answer: z.string(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
        idempotentHint: false,
      },
    },
    async ({ feature_id, question_id, answer }) => {
      try {
        return text(
          await bridge.logged("answer_question", { feature_id, question_id, answer }, () =>
            bridge.answerQuestion(feature_id, question_id, answer),
          ),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "send_followup",
    {
      title: "Send follow-up",
      description:
        "After reviewing the diff, send change requests to Copilot. Write action; Copilot resumes in the background.",
      inputSchema: z.object({
        feature_id: z.string(),
        instructions: z.string().describe("Concrete follow-ups Copilot should implement"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
        idempotentHint: false,
      },
    },
    async ({ feature_id, instructions }) => {
      try {
        return text(
          await bridge.logged("send_followup", { feature_id, instructions }, () =>
            bridge.sendFollowup(feature_id, instructions),
          ),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "get_diff",
    {
      title: "Get diff",
      description:
        "Read git status and git diff HEAD for the feature's project so you can review Copilot's work. Read-only.",
      inputSchema: z.object({ feature_id: z.string() }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
    },
    async ({ feature_id }) => {
      try {
        return text(
          await bridge.logged("get_diff", { feature_id }, () => bridge.getDiff(feature_id)),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "approve_feature",
    {
      title: "Approve feature",
      description:
        "Mark the feature approved after the acceptance criteria are met. Write action (updates .ai-bridge state only; does not revert code).",
      inputSchema: z.object({ feature_id: z.string() }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
        idempotentHint: true,
      },
    },
    async ({ feature_id }) => {
      try {
        return text(
          await bridge.logged("approve_feature", { feature_id }, () =>
            bridge.approveFeature(feature_id),
          ),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  return server;
}
