import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { RLMConfig, RLMIteration } from "./types.ts";

export const MAX_WORKSPACE_INSTRUCTIONS_CHARS = 20_000;
export const MAX_FILE_LISTING_ENTRIES = 200;
export const MAX_OUTPUT_CHARS = 5_000;

export const BASE_INSTRUCTIONS = `Act as a focused coding agent over the mounted workspace.

You receive:
- \`workspace\`: mutable project workspace path.
- \`included_paths\`: optional additional mutable workspace paths for local files, directories, or project-adjacent resources.
- \`user_message\`: the user's current request.
- \`session_history\`: detailed prior Fractal turn history with file, command, and RLM trace details.

Inspect and edit files primarily under the \`workspace\` path. Use \`included_paths\` when the task needs other mounted host paths, and edit included paths only when the user request requires it. Prefer pathlib/os operations rooted at the mounted paths.

Keep changes focused on the current user request. Inspect files before modifying them, preserve unrelated content, and verify important edits. Return only a concise user-facing response and a list of changed file paths, relative to the primary workspace when possible.`;

export function loadWorkspaceInstructions(workspacePath: string): string {
  const candidate = join(workspacePath, "AGENTS.md");
  try {
    const text = readFileSync(candidate, "utf8").trim();
    if (!text) return "";
    if (text.length > MAX_WORKSPACE_INSTRUCTIONS_CHARS) {
      return (
        text.slice(0, MAX_WORKSPACE_INSTRUCTIONS_CHARS) +
        "\n\n[AGENTS.md truncated — read the full file from the workspace.]"
      );
    }
    return text;
  } catch {
    return "";
  }
}

export function isHiddenEntry(name: string): boolean {
  return name.startsWith(".") || name === "node_modules" || name === "__pycache__" || name === ".git";
}

export function listWorkspaceFiles(
  workspacePath: string,
  maxEntries: number = MAX_FILE_LISTING_ENTRIES
): string[] {
  const results: string[] = [];
  const seen = new Set<string>();

  const walk = (dir: string, depth: number): void => {
    if (depth > 3 || results.length >= maxEntries) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (isHiddenEntry(entry)) continue;
      const full = join(dir, entry);
      seen.add(full);
      let stats: ReturnType<typeof statSync>;
      try {
        stats = statSync(full);
      } catch {
        continue;
      }
      if (stats.isDirectory()) {
        results.push(relative(workspacePath, full) + "/");
        walk(full, depth + 1);
      } else {
        results.push(relative(workspacePath, full));
      }
    }
  };

  walk(workspacePath, 0);
  return results.sort();
}

export function truncateOutput(text: string, maxChars: number = MAX_OUTPUT_CHARS): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars) + "\n[output truncated]";
}

export function buildReplHistory(iterations: RLMIteration[]): string {
  if (iterations.length === 0) return "(no prior iterations)";
  const lines: string[] = [];
  for (const iter of iterations) {
    lines.push(`--- Iteration ${iter.index} ---`);
    lines.push(`Reasoning: ${iter.reasoning || "(none)"}`);
    lines.push(`Code:`);
    lines.push(iter.code || "(none)");
    if (iter.actionError) {
      lines.push(`[Action Error] ${iter.actionError}`);
    }
    if (iter.result) {
      if (iter.result.stdout) {
        lines.push(`[stdout]`);
        lines.push(truncateOutput(iter.result.stdout));
      }
      if (iter.result.stderr) {
        lines.push(`[stderr]`);
        lines.push(truncateOutput(iter.result.stderr));
      }
      if (iter.result.error) {
        lines.push(`[execution error] ${iter.result.error}`);
      }
      if (iter.result.killed) {
        lines.push(`[execution was killed/aborted]`);
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}

export interface PromptParts {
  system: string;
  user: string;
}

export function buildPrompt(config: RLMConfig, iterations: RLMIteration[], iterationIndex: number): PromptParts {
  const fileListing = listWorkspaceFiles(config.workspace);
  const agentsMd = loadWorkspaceInstructions(config.workspace);
  const replHistory = buildReplHistory(iterations);

  const workspaceSection = agentsMd
    ? `\n## Workspace instructions (AGENTS.md)\n\nThe workspace contains an AGENTS.md file with project-specific guidance from the user. Follow it when working in this workspace; the current \`user_message\` takes precedence if they conflict.\n\n${agentsMd}`
    : "";

  const system = `${BASE_INSTRUCTIONS}${workspaceSection}

## RLM execution model

You work inside an iterative REPL environment. Write code (Python via \`python3 -c\` or shell via \`bash -c\`) and it will be executed. You will see the output, then write more code based on what you learned. This is an interactive process — explore your data, plan your approach, and build up your answer step by step across multiple iterations.

### Available interfaces
- \`workspace\`: the workspace directory path (read/write files here).
- \`included_paths\`: optional additional mutable workspace paths.
- \`user_message\`: the user's current request.
- \`session_history\`: prior REPL iteration history.
- Standard libraries and shell tools available on the system.

### Output format
Respond with a JSON object with these fields:
- \`reasoning\`: step-by-step thinking about what you know and what to do next.
- \`code\`: the code to execute. Wrap Python code in a \`python\` language block or shell in a \`bash\` block. Use \`SUBMIT(...)\` as the only content when ready to finish.
- \`language\`: "python" or "shell" (default: "python").

### Submitting results
When your work is complete, respond with \`code: "SUBMIT(response=..., changed_files=[...])"\`. This ends the loop. The \`response\` is your concise user-facing response and \`changed_files\` is a list of relative file paths you changed.

**Never mix verification and SUBMIT in the same turn.** Verify first, then submit in a separate turn.

Your work is only captured when you call \`SUBMIT(...)\`. The REPL loop keeps running until SUBMIT is called — it will NOT stop on its own.`;

  const iterationLabel = `${iterationIndex}/${config.maxIterations}`;
  const contextSection = config.context
    ? `\n<Fractal stdin context>\n${config.context}\n</Fractal stdin context>`
    : "";

  const user = `## Workspace
Path: ${config.workspace}
Files:
${fileListing.length > 0 ? fileListing.map((f) => `- ${f}`).join("\n") : "(empty workspace)"}

## Included paths
${config.include.length > 0 ? config.include.map((p) => `- ${p}`).join("\n") : "(none)"}

## Iteration
${iterationLabel}

## Session history
${replHistory}

## User message
${config.task}${contextSection}`;

  return { system, user };
}

export function parseAction(rawContent: string): {
  reasoning: string;
  code: string;
  language: "python" | "shell";
  submit: boolean;
  response: string;
  changed_files: string[];
} {
  const content = rawContent.trim();
  const reasoning = extractField(content, "reasoning") || "";
  const code = extractCode(content);
  const language = (extractField(content, "language") as "python" | "shell") || "python";

  const submitMatch = /SUBMIT\s*\(/i.test(code);
  let response = "";
  let changedFiles: string[] = [];

  if (submitMatch) {
    const responseMatch = code.match(/response\s*=\s*"""([\s\S]*?)"""/) || code.match(/response\s*=\s*"((?:[^"\\]|\\.)*)"/) || code.match(/response\s*=\s*'((?:[^'\\]|\\.)*)'/);
    if (responseMatch && responseMatch[1]) {
      response = responseMatch[1];
    }
    const filesMatch = code.match(/changed_files\s*=\s*\[([\s\S]*?)\]/);
    const filesContent = filesMatch?.[1];
    if (filesContent) {
      changedFiles = (filesContent.match(/["']([^"']+)["']/g) ?? []).map((s) =>
        s.replace(/["']/g, "")
      );
    }
    if (!response) {
      response = extractField(content, "response") || "";
    }
  }

  return {
    reasoning,
    code,
    language,
    submit: submitMatch,
    response,
    changed_files: changedFiles
  };
}

function extractField(content: string, field: string): string {
  const regex = new RegExp(`"${field}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`, "s");
  const match = content.match(regex);
  if (match && match[1]) return JSON.parse(`"${match[1]}"`);
  const singleRegex = new RegExp(`"${field}"\\s*:\\s*'((?:[^'\\\\]|\\\\.)*)'`, "s");
  const singleMatch = content.match(singleRegex);
  if (singleMatch && singleMatch[1]) return singleMatch[1];
  return "";
}

function extractCode(content: string): string {
  const codeBlockMatch = content.match(/```(?:python|py|bash|shell|sh)?\s*\n([\s\S]*?)```/);
  if (codeBlockMatch && codeBlockMatch[1]) return codeBlockMatch[1].trim();
  const codeField = extractRawField(content, "code");
  if (codeField) return codeField;
  return content;
}

function extractRawField(content: string, field: string): string {
  const regex = new RegExp(`"${field}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`, "s");
  const match = content.match(regex);
  if (match && match[1]) {
    try {
      return JSON.parse(`"${match[1]}"`);
    } catch {
      return match[1];
    }
  }
  return "";
}
