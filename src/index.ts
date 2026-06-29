import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { executeFractalDelegate } from "./tool.ts";

export const FRACTAL_TOOL_NAME = "fractal_rlm";

const fractalParams = Type.Object({
  task: Type.String({
    description:
      "Self-contained task to delegate to Fractal. Include desired outcome, constraints, and what Pi should inspect after Fractal returns."
  }),
  context: Type.Optional(
    Type.String({
      description: "Optional extra context, such as diffs, logs, failing tests, or surrounding discussion."
    })
  ),
  workspace: Type.Optional(
    Type.String({
      description: "Workspace directory Fractal should operate on. Defaults to Pi's current working directory."
    })
  ),
  include: Type.Optional(
    Type.Array(Type.String(), {
      description: "Additional directories accessible to the RLM executor, equivalent to repeated --include flags."
    })
  ),
  resume: Type.Optional(Type.String({ description: "Existing Fractal session id to resume." })),
  maxIterations: Type.Optional(
    Type.Number({
      minimum: 1,
      description: "Maximum RLM iterations for this turn (default 30)."
    })
  ),
  lm: Type.Optional(Type.String({ description: "Main LLM model override (OpenAI-compatible model id)." })),
  subLm: Type.Optional(Type.String({ description: "Sub-model override (reserved for future use)." })),
  debug: Type.Optional(Type.Boolean({ description: "Enable debug logging." })),
  fresh: Type.Optional(Type.Boolean({ description: "Start a fresh session (no resume)." })),
  ephemeral: Type.Optional(Type.Boolean({ description: "Use a throwaway session and discard it after the run." }))
});

export default function fractalExtension(pi: ExtensionAPI): void {
  pi.registerTool({
    name: FRACTAL_TOOL_NAME,
    label: "Fractal RLM",
    description:
      "Delegate an autonomous coding or analysis task to Fractal's Recursive Language Model runtime. The native RLM loop calls an OpenAI-compatible LLM, executes generated code in the workspace, and returns the final response, changed files, usage, and session id.",
    promptSnippet: "Delegate a self-contained task to Fractal's native Recursive Language Model runtime",
    promptGuidelines: [
      "Use fractal_rlm for large-context, exploratory, or independent coding tasks that benefit from Fractal's recursive runtime.",
      "Pass a self-contained task and any critical context; Fractal runs in the workspace and may modify files.",
      "After fractal_rlm returns changed files, inspect the changes before claiming the task is complete."
    ],
    parameters: fractalParams,
    executionMode: "sequential",
    execute: async (_toolCallId, params, signal, onUpdate, ctx) =>
      executeFractalDelegate(params, ctx, signal, onUpdate)
  });
}
