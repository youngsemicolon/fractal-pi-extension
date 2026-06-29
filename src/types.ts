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

export interface LLMMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LLMUsage {
  input_tokens: number;
  output_tokens: number;
  cost: number;
}

export interface LLMResponse {
  content: string;
  usage: LLMUsage;
  model: string;
}

export interface RLMAction {
  reasoning: string;
  code: string;
  submit: boolean;
  response: string;
  changed_files: string[];
}

export interface ExecutionResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  durationMs: number;
  killed: boolean;
  error: string | null;
}

export interface RLMIteration {
  index: number;
  reasoning: string;
  code: string;
  result: ExecutionResult | null;
  submitted: boolean;
  actionError: string | null;
}

export interface RLMConfig {
  workspace: string;
  task: string;
  context: string;
  include: string[];
  maxIterations: number;
  lm: string;
  subLm: string;
  debug: boolean;
  sessionId: string;
  resume: string | null;
  fresh: boolean;
  ephemeral: boolean;
}

export interface FractalRun {
  result: FractalHeadlessResult;
  logs: string;
  logsTruncated: boolean;
}

export interface FractalToolDetails {
  result: FractalHeadlessResult;
  logs: string;
  logsTruncated: boolean;
}
