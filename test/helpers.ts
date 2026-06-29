import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ExecutionResult,
  FractalHeadlessResult,
  FractalRun,
  FractalUsage,
  LLMResponse
} from "../src/types.ts";

export function makeTempDir(prefix = "fractal-pi-test-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function makeTempWorkspace(): string {
  const dir = makeTempDir("fractal-ws-");
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "hello.txt"), "hello world\n", "utf8");
  writeFileSync(join(dir, "AGENTS.md"), "# Test Workspace\n", "utf8");
  return dir;
}

export function cleanupDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // best-effort
  }
}

export function makeUsage(overrides: Partial<FractalUsage> = {}): FractalUsage {
  return {
    input_tokens: 10,
    output_tokens: 5,
    cost: 0.0123,
    duration_ms: 42,
    iterations: 2,
    context_tokens: 9,
    ...overrides
  };
}

export function makeHeadlessResult(
  overrides: Partial<FractalHeadlessResult> = {}
): FractalHeadlessResult {
  return {
    session_id: "session-123",
    workspace: "/repo",
    status: "succeeded",
    response: "final response",
    changed_files: ["src/example.ts"],
    usage: makeUsage(),
    error: null,
    ...overrides
  };
}

export function makeRun(
  resultOverrides: Partial<FractalHeadlessResult> = {},
  runOverrides: Partial<FractalRun> = {}
): FractalRun {
  return {
    result: makeHeadlessResult(resultOverrides),
    logs: "",
    logsTruncated: false,
    ...runOverrides
  };
}

export function makeLLMResponse(overrides: Partial<LLMResponse> = {}): LLMResponse {
  return {
    content: "assistant response",
    usage: { input_tokens: 10, output_tokens: 5, cost: 0.001 },
    model: "test-model",
    ...overrides
  };
}

export function makeExecutionResult(
  overrides: Partial<ExecutionResult> = {}
): ExecutionResult {
  return {
    stdout: "",
    stderr: "",
    exitCode: 0,
    durationMs: 10,
    killed: false,
    error: null,
    ...overrides
  };
}

export function assertPath(path: string): void {
  if (!existsSync(path)) throw new Error(`Expected path not found: ${path}`);
}
