import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams, SpawnOptionsWithoutStdio } from "node:child_process";
import type {
  FractalCommandConfig,
  FractalHeadlessResult,
  FractalProcessResult,
  FractalRun,
  FractalRunRequest,
  FractalStatus,
  FractalUsage
} from "./types.ts";
import { FRACTAL_STATUSES } from "./types.ts";

export const DEFAULT_PROCESS_OUTPUT_LIMIT_BYTES = 10 * 1024 * 1024;

type SpawnFunction = (
  command: string,
  args: readonly string[],
  options: SpawnOptionsWithoutStdio
) => ChildProcessWithoutNullStreams;

export interface RunFractalOptions {
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  spawnFn?: SpawnFunction;
  outputLimitBytes?: number;
}

export class FractalCliError extends Error {
  constructor(
    message: string,
    readonly details: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = "FractalCliError";
  }
}

export function buildFractalMessage(task: string, context?: string): string {
  const trimmedContext = context?.trim();
  if (!trimmedContext) return task;
  return `${task}\n\n<Fractal stdin context>\n${trimmedContext}\n</Fractal stdin context>`;
}

export function parseCommandArgs(value: string | undefined): string[] {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) {
      throw new FractalCliError("FRACTAL_PI_COMMAND_ARGS must be a JSON string array.");
    }
    return parsed;
  }
  return trimmed.split(/\s+/);
}

export function resolveFractalCommand(env: NodeJS.ProcessEnv = process.env): FractalCommandConfig {
  const command = firstNonEmpty(env.FRACTAL_PI_COMMAND, env.FRACTAL_COMMAND) ?? "fractal";
  const argsValue = firstNonEmpty(env.FRACTAL_PI_COMMAND_ARGS, env.FRACTAL_ARGS);
  return { command, baseArgs: parseCommandArgs(argsValue) };
}

export function buildFractalArgs(request: FractalRunRequest): string[] {
  if (request.fresh && request.ephemeral) {
    throw new FractalCliError("Use either fresh or ephemeral sandbox mode, not both.");
  }
  if (request.maxIterations !== undefined && (!Number.isInteger(request.maxIterations) || request.maxIterations < 1)) {
    throw new FractalCliError("maxIterations must be a positive integer.");
  }

  const args = ["-p", "-", "--json", "--quiet", "--workspace", request.workspace];
  appendOption(args, "--resume", request.resume);
  appendNumberOption(args, "--max-iterations", request.maxIterations);
  appendOption(args, "--lm", request.lm);
  appendOption(args, "--sub-lm", request.subLm);
  for (const includedPath of request.include ?? []) appendOption(args, "--include", includedPath);
  if (request.debug) args.push("--debug");
  if (request.fresh) args.push("--fresh");
  if (request.ephemeral) args.push("--ephemeral");
  return args;
}

export async function runFractalHeadless(request: FractalRunRequest, options: RunFractalOptions = {}): Promise<FractalRun> {
  const commandConfig = resolveFractalCommand(options.env);
  const outputLimitBytes = options.outputLimitBytes ?? DEFAULT_PROCESS_OUTPUT_LIMIT_BYTES;
  const args = [...commandConfig.baseArgs, ...buildFractalArgs(request)];
  const message = buildFractalMessage(request.task, request.context);
  const processOptions: {
    cwd: string;
    signal?: AbortSignal;
    spawnFn: SpawnFunction;
    outputLimitBytes: number;
  } = {
    cwd: request.workspace,
    spawnFn: options.spawnFn ?? spawn,
    outputLimitBytes
  };
  if (options.signal !== undefined) processOptions.signal = options.signal;
  const processResult = await runProcess(commandConfig.command, args, message, processOptions);

  if (processResult.killed && options.signal?.aborted) {
    throw new FractalCliError("Fractal delegation aborted.", { command: commandConfig.command, args });
  }
  if (processResult.stdoutTruncated) {
    throw new FractalCliError("Fractal stdout exceeded the configured output limit.", {
      command: commandConfig.command,
      args,
      limitBytes: outputLimitBytes
    });
  }

  const result = parseHeadlessResult(processResult.stdout);
  if (processResult.exitCode !== 0 && result.status === "succeeded") {
    throw new FractalCliError("Fractal exited non-zero but reported success.", {
      command: commandConfig.command,
      args,
      exitCode: processResult.exitCode,
      stderr: processResult.stderr
    });
  }

  return {
    command: commandConfig.command,
    args,
    exitCode: processResult.exitCode,
    signal: processResult.signal,
    stderr: processResult.stderr,
    stderrTruncated: processResult.stderrTruncated,
    result
  };
}

export function parseHeadlessResult(stdout: string): FractalHeadlessResult {
  const text = stdout.trim();
  if (!text) throw new FractalCliError("Fractal produced no JSON on stdout.");

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new FractalCliError("Fractal stdout was not valid JSON.", {
      cause: String(error)
    });
  }

  const value = requireObject(parsed, "Fractal JSON");
  const status = requireStatus(value.status);
  return {
    session_id: requireString(value.session_id, "session_id"),
    workspace: requireString(value.workspace, "workspace"),
    status,
    response: requireString(value.response, "response"),
    changed_files: requireStringArray(value.changed_files, "changed_files"),
    usage: requireUsage(value.usage),
    error: requireNullableString(value.error, "error")
  };
}

async function runProcess(
  command: string,
  args: string[],
  stdinText: string,
  options: {
    cwd: string;
    signal?: AbortSignal;
    spawnFn: SpawnFunction;
    outputLimitBytes: number;
  }
): Promise<FractalProcessResult> {
  return new Promise((resolve, reject) => {
    const child = options.spawnFn(command, args, {
      cwd: options.cwd,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"]
    });
    const stdout = collectLimitedStream(child.stdout, options.outputLimitBytes);
    const stderr = collectLimitedStream(child.stderr, options.outputLimitBytes);
    let killed = false;
    let settled = false;

    const kill = () => {
      killed = true;
      child.kill("SIGTERM");
    };

    if (options.signal?.aborted) kill();
    else options.signal?.addEventListener("abort", kill, { once: true });

    child.once("error", (error) => {
      options.signal?.removeEventListener("abort", kill);
      settled = true;
      reject(new FractalCliError("Failed to start Fractal.", { cause: error.message, command, args }));
    });
    child.once("close", (exitCode, signal) => {
      options.signal?.removeEventListener("abort", kill);
      if (settled) return;
      settled = true;
      resolve({
        stdout: stdout.content(),
        stderr: stderr.content(),
        exitCode: exitCode ?? 0,
        signal,
        killed,
        stdoutTruncated: stdout.truncated(),
        stderrTruncated: stderr.truncated()
      });
    });

    child.stdin.end(stdinText);
  });
}

function collectLimitedStream(stream: NodeJS.ReadableStream, limitBytes: number) {
  const chunks: Buffer[] = [];
  let keptBytes = 0;
  let totalBytes = 0;
  stream.on("data", (chunk: Buffer | string) => {
    const buffer = Buffer.from(chunk);
    totalBytes += buffer.byteLength;
    const remaining = limitBytes - keptBytes;
    const kept = buffer.subarray(0, Math.max(0, remaining));
    chunks.push(kept);
    keptBytes += kept.byteLength;
  });
  return {
    content: () => Buffer.concat(chunks).toString("utf8"),
    truncated: () => totalBytes > keptBytes
  };
}

function appendOption(args: string[], flag: string, value: string | undefined): void {
  const trimmed = value?.trim();
  if (trimmed) args.push(flag, trimmed);
}

function appendNumberOption(args: string[], flag: string, value: number | undefined): void {
  if (value !== undefined) args.push(flag, String(value));
}

function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

function requireObject(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new FractalCliError(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string") throw new FractalCliError(`Fractal JSON field ${label} must be a string.`);
  return value;
}

function requireNullableString(value: unknown, label: string): string | null {
  if (value === null) return null;
  return requireString(value, label);
}

function requireStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new FractalCliError(`Fractal JSON field ${label} must be a string array.`);
  }
  return value;
}

function requireStatus(value: unknown): FractalStatus {
  if (typeof value === "string" && (FRACTAL_STATUSES as readonly string[]).includes(value)) {
    return value as FractalStatus;
  }
  throw new FractalCliError("Fractal JSON field status is not recognized.");
}

function requireUsage(value: unknown): FractalUsage | null {
  if (value === null) return null;
  const usage = requireObject(value, "Fractal JSON field usage");
  return {
    input_tokens: requireNumber(usage.input_tokens, "usage.input_tokens"),
    output_tokens: requireNumber(usage.output_tokens, "usage.output_tokens"),
    cost: requireNumber(usage.cost, "usage.cost"),
    duration_ms: requireNumber(usage.duration_ms, "usage.duration_ms"),
    iterations: requireNumber(usage.iterations, "usage.iterations"),
    context_tokens: requireNumber(usage.context_tokens, "usage.context_tokens")
  };
}

function requireNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new FractalCliError(`Fractal JSON field ${label} must be a finite number.`);
  }
  return value;
}
