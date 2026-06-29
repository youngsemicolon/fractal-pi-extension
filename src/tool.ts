import type { AgentToolUpdateCallback } from "@earendil-works/pi-coding-agent";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { formatFractalRun } from "./format.ts";
import { runRlmLoop, type RlmLoopOptions } from "./rlm-loop.ts";
import type { FractalRun, FractalRunRequest, FractalToolDetails, FractalToolParams } from "./types.ts";

export type FractalRunner = (
  request: FractalRunRequest,
  options: { signal?: AbortSignal }
) => Promise<FractalRun>;

export async function executeFractalDelegate(
  params: FractalToolParams,
  ctx: Pick<ExtensionContext, "cwd">,
  signal: AbortSignal | undefined,
  onUpdate: AgentToolUpdateCallback<FractalToolDetails> | undefined,
  runner: FractalRunner = (request, options) =>
    runRlmLoop(request, { ...(options.signal ? { signal: options.signal } : {}) })
) {
  const workspace = params.workspace?.trim() || ctx.cwd;
  onUpdate?.({
    content: [{ type: "text", text: `Starting Fractal RLM in ${workspace}...` }],
    details: undefined as unknown as FractalToolDetails
  });
  const runnerOptions: { signal?: AbortSignal } = {};
  if (signal !== undefined) runnerOptions.signal = signal;
  const run = await runner({ ...params, workspace }, runnerOptions);
  const text = formatFractalRun(run);
  const details: FractalToolDetails = {
    result: run.result,
    logs: run.logs,
    logsTruncated: run.logsTruncated
  };
  return {
    content: [{ type: "text" as const, text }],
    details
  };
}

export type { RlmLoopOptions } from "./rlm-loop.ts";
