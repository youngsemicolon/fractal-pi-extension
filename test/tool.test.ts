import { describe, expect, it } from "vitest";
import { executeFractalDelegate } from "../src/tool.ts";
import type { FractalRun, FractalRunRequest } from "../src/types.ts";

const makeRun = (request: FractalRunRequest): FractalRun => ({
  command: "fractal",
  args: ["-p", "-", "--workspace", request.workspace],
  exitCode: 0,
  signal: null,
  stderr: "",
  stderrTruncated: false,
  result: {
    session_id: "session",
    workspace: request.workspace,
    status: "succeeded",
    response: `done:${request.task}`,
    changed_files: [],
    usage: null,
    error: null
  }
});

describe("executeFractalDelegate", () => {
  it("uses ctx.cwd as default workspace and emits a progress update", async () => {
    const updates: unknown[] = [];
    const result = await executeFractalDelegate(
      { task: "task" },
      { cwd: "/repo" },
      undefined,
      (update) => updates.push(update),
      async (request) => makeRun(request)
    );
    expect(updates).toHaveLength(1);
    expect(result.details.result.workspace).toBe("/repo");
    expect(result.content[0]?.type).toBe("text");
    expect(result.content[0]?.text).toContain("done:task");
  });

  it("uses trimmed explicit workspace and forwards AbortSignal", async () => {
    const controller = new AbortController();
    let seenSignal: AbortSignal | undefined;
    const result = await executeFractalDelegate(
      { task: "other", workspace: " /custom " },
      { cwd: "/repo" },
      controller.signal,
      undefined,
      async (request, options) => {
        seenSignal = options.signal;
        return makeRun(request);
      }
    );
    expect(seenSignal).toBe(controller.signal);
    expect(result.details.args).toContain("/custom");
  });
});

