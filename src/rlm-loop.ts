import type {
  ExecutionResult,
  FractalHeadlessResult,
  FractalRun,
  FractalRunRequest,
  FractalStatus,
  FractalUsage,
  RLMConfig,
  RLMIteration
} from "./types.ts";
import { LlmClient, type LlmClientOptions } from "./llm-client.ts";
import { CodeExecutor } from "./executor.ts";
import { buildPrompt, parseAction } from "./prompt.ts";
import { FractalSession, newSessionId, utcNow, type SessionHistoryTurn } from "./session.ts";

export const DEFAULT_MAX_ITERATIONS = 30;

export const MAX_ITERATIONS_ERROR =
  "Reached max iterations before SUBMIT; response came from fallback extraction.";
export const INTERRUPTED_ERROR = "Turn interrupted by user.";

export interface RlmLoopOptions {
  llmOptions?: LlmClientOptions;
  executor?: CodeExecutor;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
  llmClient?: LlmClient;
}

export class RlmLoopError extends Error {
  constructor(
    message: string,
    readonly details: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = "RlmLoopError";
  }
}

export function buildConfig(request: FractalRunRequest): RLMConfig {
  const maxIterations = request.maxIterations ?? DEFAULT_MAX_ITERATIONS;
  if (!Number.isInteger(maxIterations) || maxIterations < 1) {
    throw new RlmLoopError("maxIterations must be a positive integer.");
  }
  if (request.fresh && request.ephemeral) {
    throw new RlmLoopError("Use either fresh or ephemeral sandbox mode, not both.");
  }
  return {
    workspace: request.workspace,
    task: request.task,
    context: request.context?.trim() ?? "",
    include: request.include ?? [],
    maxIterations,
    lm: request.lm?.trim() ?? "",
    subLm: request.subLm?.trim() ?? "",
    debug: request.debug ?? false,
    sessionId: request.resume ?? newSessionId(),
    resume: request.resume ?? null,
    fresh: request.fresh ?? false,
    ephemeral: request.ephemeral ?? false
  };
}

export async function runRlmLoop(
  request: FractalRunRequest,
  options: RlmLoopOptions = {}
): Promise<FractalRun> {
  const config = buildConfig(request);
  const startTime = Date.now();
  const logs: string[] = [];

  const llm = options.llmClient ?? new LlmClient({ ...options.llmOptions, ...(config.lm ? { model: config.lm } : {}) });
  const executor = options.executor ?? new CodeExecutor({ workspace: config.workspace });

  const session = config.resume
    ? FractalSession.load(config.workspace, config.resume)
    : new FractalSession(undefined, config.sessionId);

  const iterations: RLMIteration[] = [];
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCost = 0;
  let lastContextTokens = 0;
  let status: FractalStatus = "succeeded";
  let response = "";
  let changedFiles: string[] = [];
  let error: string | null = null;
  let submitted = false;

  options.onProgress?.(`Starting RLM loop in ${config.workspace} (session ${session.session_id})`);

  for (let i = 1; i <= config.maxIterations; i++) {
    if (options.signal?.aborted) {
      status = "interrupted";
      error = INTERRUPTED_ERROR;
      break;
    }

    const { system, user } = buildPrompt(config, iterations, i);
    options.onProgress?.(`Iteration ${i}/${config.maxIterations}`);

    let llmContent: string;
    try {
      const llmResponse = await llm.chat(
        [
          { role: "system", content: system },
          { role: "user", content: user }
        ],
        { ...(options.signal ? { signal: options.signal } : {}) }
      );
      totalInputTokens += llmResponse.usage.input_tokens;
      totalOutputTokens += llmResponse.usage.output_tokens;
      totalCost += llmResponse.usage.cost;
      lastContextTokens = llmResponse.usage.input_tokens;
      llmContent = llmResponse.content;
    } catch (err) {
      status = "failed";
      error = err instanceof Error ? err.message : String(err);
      logs.push(`[LLM error] ${error}`);
      break;
    }

    let action;
    try {
      action = parseAction(llmContent);
    } catch (err) {
      const msg = (err as Error).message;
      const iter: RLMIteration = {
        index: i,
        reasoning: "",
        code: llmContent,
        result: null,
        submitted: false,
        actionError: `Failed to parse action: ${msg}`
      };
      iterations.push(iter);
      logs.push(`[parse error] ${msg}`);
      continue;
    }

    if (action.submit) {
      response = action.response;
      changedFiles = action.changed_files;
      submitted = true;
      iterations.push({
        index: i,
        reasoning: action.reasoning,
        code: action.code,
        result: null,
        submitted: true,
        actionError: null
      });
      logs.push(`[submit] iteration ${i}`);
      break;
    }

    let execResult: ExecutionResult | null = null;
    try {
      execResult = await executor.execute(action.code, action.language, options.signal);
      logs.push(`[exec] iteration ${i}: exit=${execResult.exitCode}, ${execResult.durationMs}ms`);
      if (execResult.stdout) logs.push(`[stdout] ${execResult.stdout.slice(0, 200)}`);
      if (execResult.stderr) logs.push(`[stderr] ${execResult.stderr.slice(0, 200)}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      execResult = {
        stdout: "",
        stderr: "",
        exitCode: -1,
        durationMs: 0,
        killed: false,
        error: msg
      };
      logs.push(`[exec error] ${msg}`);
    }

    iterations.push({
      index: i,
      reasoning: action.reasoning,
      code: action.code,
      result: execResult,
      submitted: false,
      actionError: null
    });

    if (options.signal?.aborted) {
      status = "interrupted";
      error = INTERRUPTED_ERROR;
      break;
    }
  }

  if (!submitted && status === "succeeded") {
    status = "max_iterations";
    error = MAX_ITERATIONS_ERROR;
    response = extractFallbackResponse(iterations);
    changedFiles = extractFallbackChangedFiles(iterations);
  }

  const durationMs = Date.now() - startTime;
  const usage: FractalUsage | null =
    totalInputTokens === 0 && totalOutputTokens === 0
      ? null
      : {
          input_tokens: totalInputTokens,
          output_tokens: totalOutputTokens,
          cost: totalCost,
          duration_ms: durationMs,
          iterations: iterations.length,
          context_tokens: lastContextTokens
        };

  const turn: SessionHistoryTurn = {
    turn_id: newSessionId(),
    user_message: config.task,
    status,
    response,
    files_read: [],
    files_modified: changedFiles,
    commands_run: iterations.map((it) => it.code).filter((c) => c.length > 0),
    error,
    iterations,
    created_at: utcNow(),
    updated_at: utcNow()
  };
  session.addTurn(turn);
  try {
    FractalSession.save(config.workspace, session);
  } catch {
    // session save is best-effort
  }

  const result: FractalHeadlessResult = {
    session_id: session.session_id,
    workspace: config.workspace,
    status,
    response,
    changed_files: changedFiles,
    usage,
    error
  };

  const fullLogs = logs.join("\n");
  const maxLogBytes = 100 * 1024;
  const logsTruncated = Buffer.byteLength(fullLogs, "utf8") > maxLogBytes;

  return {
    result,
    logs: logsTruncated ? Buffer.from(fullLogs, "utf8").subarray(0, maxLogBytes).toString("utf8") : fullLogs,
    logsTruncated
  };
}

export function extractFallbackResponse(iterations: RLMIteration[]): string {
  for (let i = iterations.length - 1; i >= 0; i--) {
    const iter = iterations[i]!;
    if (iter.result?.stdout) {
      const lines = iter.result.stdout.trim().split("\n");
      return lines[lines.length - 1]!;
    }
  }
  return "Max iterations reached without a SUBMIT call.";
}

export function extractFallbackChangedFiles(iterations: RLMIteration[]): string[] {
  const files = new Set<string>();
  for (const iter of iterations) {
    if (iter.result?.stdout) {
      const matches = iter.result.stdout.match(/(?:changed|modified|wrote)[:\s]+([^\n]+)/gi);
      if (matches) {
        for (const m of matches) {
          const parts = m.split(/[:\s]+/).slice(1);
          for (const p of parts) {
            const trimmed = p.trim().replace(/["']/g, "");
            if (trimmed) files.add(trimmed);
          }
        }
      }
    }
  }
  return [...files];
}
