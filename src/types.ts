export const FRACTAL_STATUSES = ["succeeded", "failed", "max_iterations", "interrupted"] as const;

export type FractalStatus = (typeof FRACTAL_STATUSES)[number];

export interface FractalUsage {
  input_tokens: number;
  output_tokens: number;
  cost: number;
  duration_ms: number;
  iterations: number;
  context_tokens: number;
}

export interface FractalHeadlessResult {
  session_id: string;
  workspace: string;
  status: FractalStatus;
  response: string;
  changed_files: string[];
  usage: FractalUsage | null;
  error: string | null;
}

export interface FractalToolParams {
  task: string;
  context?: string;
  workspace?: string;
  include?: string[];
  resume?: string;
  maxIterations?: number;
  lm?: string;
  subLm?: string;
  debug?: boolean;
  fresh?: boolean;
  ephemeral?: boolean;
}

export interface FractalRunRequest extends FractalToolParams {
  workspace: string;
}

export interface FractalCommandConfig {
  command: string;
  baseArgs: string[];
}

export interface FractalProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  signal: NodeJS.Signals | null;
  killed: boolean;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
}

export interface FractalRun {
  command: string;
  args: string[];
  exitCode: number;
  signal: NodeJS.Signals | null;
  stderr: string;
  stderrTruncated: boolean;
  result: FractalHeadlessResult;
}

export interface FractalToolDetails {
  command: string;
  args: string[];
  exitCode: number;
  signal: NodeJS.Signals | null;
  stderr: string;
  stderrTruncated: boolean;
  result: FractalHeadlessResult;
}

