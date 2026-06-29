import { execFile } from "node:child_process";
import type { ExecFileException } from "node:child_process";
import type { ExecutionResult } from "./types.ts";

export const DEFAULT_EXECUTION_TIMEOUT_MS = 30_000;
export const DEFAULT_OUTPUT_LIMIT_BYTES = 1 * 1024 * 1024;

type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: Record<string, unknown>,
  callback: (error: ExecFileException | null, stdout: string, stderr: string) => void
) => void;

export interface ExecutorOptions {
  workspace: string;
  timeoutMs?: number;
  outputLimitBytes?: number;
  env?: NodeJS.ProcessEnv;
  execFileFn?: ExecFileFn;
  signal?: AbortSignal;
}

export class ExecutorError extends Error {
  constructor(
    message: string,
    readonly details: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = "ExecutorError";
  }
}

export interface Executor {
  execute(code: string, language: "python" | "shell", signal?: AbortSignal): Promise<ExecutionResult>;
  shutdown(): void;
}

export function truncateOutput(text: string, limitBytes: number): { content: string; truncated: boolean } {
  const buffer = Buffer.from(text, "utf8");
  if (buffer.byteLength <= limitBytes) return { content: text, truncated: false };
  return { content: buffer.subarray(0, limitBytes).toString("utf8"), truncated: true };
}

export class CodeExecutor implements Executor {
  private readonly workspace: string;
  private readonly timeoutMs: number;
  private readonly outputLimitBytes: number;
  private readonly env: NodeJS.ProcessEnv;
  private readonly execFileFn: ExecFileFn;

  constructor(options: ExecutorOptions) {
    this.workspace = options.workspace;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_EXECUTION_TIMEOUT_MS;
    this.outputLimitBytes = options.outputLimitBytes ?? DEFAULT_OUTPUT_LIMIT_BYTES;
    this.env = options.env ?? process.env;
    this.execFileFn = options.execFileFn ?? execFile;
  }

  async execute(
    code: string,
    language: "python" | "shell",
    signal?: AbortSignal
  ): Promise<ExecutionResult> {
    if (language === "python") return this.executePython(code, signal);
    return this.executeShell(code, signal);
  }

  shutdown(): void {}

  private executePython(code: string, signal?: AbortSignal): Promise<ExecutionResult> {
    return this.runProcess("python3", ["-c", code], signal);
  }

  private executeShell(code: string, signal?: AbortSignal): Promise<ExecutionResult> {
    return this.runProcess("bash", ["-c", code], signal);
  }

  private runProcess(
    file: string,
    args: readonly string[],
    signal?: AbortSignal
  ): Promise<ExecutionResult> {
    return new Promise((resolve) => {
      const start = Date.now();
      let killed = false;
      let settled = false;

      const childEnv: NodeJS.ProcessEnv = {
        ...this.env,
        PYTHONUNBUFFERED: "1",
        PYTHONDONTWRITEBYTECODE: "1"
      };

      const execOptions: Record<string, unknown> = {
        cwd: this.workspace,
        env: childEnv,
        maxBuffer: this.outputLimitBytes * 2,
        timeout: this.timeoutMs,
        windowsHide: true
      };

      if (signal?.aborted) {
        killed = true;
        resolve(this.buildAbortedResult(start, killed));
        return;
      }

      const cleanup = () => {
        signal?.removeEventListener("abort", onAbort);
      };

      const onAbort = () => {
        killed = true;
      };

      signal?.addEventListener("abort", onAbort, { once: true });

      this.execFileFn(file, args, execOptions, (error, stdout, stderr) => {
        if (settled) return;
        settled = true;
        cleanup();

        const durationMs = Date.now() - start;
        const truncatedStdout = truncateOutput(stdout, this.outputLimitBytes);
        const truncatedStderr = truncateOutput(stderr, this.outputLimitBytes);

        if (error) {
          const isTimeout = (error as ExecFileException).code === "ETIMEDOUT";
          const errMsg = error.message;
          resolve({
            stdout: truncatedStdout.content,
            stderr: truncatedStderr.content,
            exitCode: (error as ExecFileException).code === "ENOENT" ? -1 : (error.errno ?? 1),
            durationMs,
            killed: killed || isTimeout,
            error: (error as ExecFileException).code === "ENOENT" ? `${file} not found` : errMsg
          });
        } else {
          resolve({
            stdout: truncatedStdout.content,
            stderr: truncatedStderr.content,
            exitCode: 0,
            durationMs,
            killed,
            error: null
          });
        }
      });

      if (killed) {
        settled = true;
        cleanup();
        resolve(this.buildAbortedResult(start, true));
      }
    });
  }

  private buildAbortedResult(start: number, killed: boolean): ExecutionResult {
    return {
      stdout: "",
      stderr: "",
      exitCode: -1,
      durationMs: Date.now() - start,
      killed,
      error: "Execution aborted."
    };
  }
}
