import { describe, expect, it } from "vitest";
import { executeFractalDelegate } from "../src/tool.ts";
import type { FractalRun, FractalRunRequest } from "../src/types.ts";
import { makeRun } from "./helpers.ts";
import { beforeEach, afterEach, vi } from "vitest";

const makeRunFor = (request: FractalRunRequest): FractalRun =>
  makeRun({
    session_id: "session",
    workspace: request.workspace,
    status: "succeeded",
    response: `done:${request.task}`,
    changed_files: [],
    usage: null,
    error: null
  });

let origEnv: NodeJS.ProcessEnv;
let origFetch: typeof fetch;

beforeEach(() => {
  origEnv = { ...process.env };
  origFetch = global.fetch;
  process.env.OPENROUTER_API_KEY = "test-key";
  global.fetch = vi.fn(async () =>
    ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: '```python\nSUBMIT(response="done", changed_files=[])\n```' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 }
      }),
      text: async () => ""
    }) as unknown as Response
  ) as unknown as typeof fetch;
});

afterEach(() => {
  process.env = origEnv;
  global.fetch = origFetch;
});

describe("executeFractalDelegate", () => {
  it("uses ctx.cwd as default workspace and emits a progress update", async () => {
    const updates: unknown[] = [];
    const result = await executeFractalDelegate(
      { task: "task" },
      { cwd: "/repo" },
      undefined,
      (update) => updates.push(update),
      async (request) => makeRunFor(request)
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
        return makeRunFor(request);
      }
    );
    expect(seenSignal).toBe(controller.signal);
    expect(result.details.result.workspace).toBe("/custom");
    expect(result.details.logs).toBe("");
    expect(result.details.logsTruncated).toBe(false);
  });

  it("returns text content and details with logs from the runner", async () => {
    const result = await executeFractalDelegate(
      { task: "t", workspace: "/w" },
      { cwd: "/repo" },
      undefined,
      undefined,
      async (request) => ({
        ...makeRunFor(request),
        logs: "some logs here",
        logsTruncated: true
      })
    );
    expect(result.details.logs).toBe("some logs here");
    expect(result.details.logsTruncated).toBe(true);
  });

  it("uses the default runner when no custom runner provided", async () => {
    const workspace = "/tmp";
    const result = await executeFractalDelegate(
      { task: "default runner task", workspace },
      { cwd: "/repo" },
      undefined,
      undefined
    );
    expect(result.details.result.workspace).toBe(workspace);
    expect(result.content[0]?.type).toBe("text");
  });

  it("uses the default runner with a signal provided", async () => {
    const controller = new AbortController();
    const workspace = "/tmp";
    const result = await executeFractalDelegate(
      { task: "default runner with signal", workspace },
      { cwd: "/repo" },
      controller.signal,
      undefined
    );
    expect(result.details.result.workspace).toBe(workspace);
    expect(result.content[0]?.type).toBe("text");
  });
});
