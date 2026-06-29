import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { writeFileSync, mkdirSync } from "node:fs";
import {
  DEFAULT_MAX_ITERATIONS,
  MAX_ITERATIONS_ERROR,
  INTERRUPTED_ERROR,
  RlmLoopError,
  buildConfig,
  runRlmLoop,
  extractFallbackResponse,
  extractFallbackChangedFiles,
  type RlmLoopOptions
} from "../src/rlm-loop.ts";
import { LlmClient } from "../src/llm-client.ts";
import { CodeExecutor } from "../src/executor.ts";
import { makeTempWorkspace, cleanupDir, makeTempDir } from "./helpers.ts";
import type { FractalRunRequest, LLMResponse, RLMIteration } from "../src/types.ts";

describe("constants", () => {
  it("exports expected values", () => {
    expect(DEFAULT_MAX_ITERATIONS).toBe(30);
    expect(MAX_ITERATIONS_ERROR).toContain("max iterations");
    expect(INTERRUPTED_ERROR).toContain("interrupted");
  });
});

describe("RlmLoopError", () => {
  it("carries message and details", () => {
    const err = new RlmLoopError("boom", { info: 1 });
    expect(err.message).toBe("boom");
    expect(err.details).toEqual({ info: 1 });
    expect(err.name).toBe("RlmLoopError");
    expect(err).toBeInstanceOf(Error);
  });

  it("defaults details to empty object", () => {
    const err = new RlmLoopError("boom");
    expect(err.details).toEqual({});
  });
});

describe("buildConfig", () => {
  const baseRequest = (workspace: string): FractalRunRequest => ({
    task: "test task",
    workspace
  });

  it("builds config with defaults", () => {
    const config = buildConfig(baseRequest("/ws"));
    expect(config.workspace).toBe("/ws");
    expect(config.task).toBe("test task");
    expect(config.context).toBe("");
    expect(config.include).toEqual([]);
    expect(config.maxIterations).toBe(DEFAULT_MAX_ITERATIONS);
    expect(config.lm).toBe("");
    expect(config.subLm).toBe("");
    expect(config.debug).toBe(false);
    expect(config.fresh).toBe(false);
    expect(config.ephemeral).toBe(false);
    expect(config.resume).toBeNull();
    expect(config.sessionId).toHaveLength(32);
  });

  it("builds config with all options provided", () => {
    const config = buildConfig({
      task: "task",
      workspace: "/ws",
      context: "  context  ",
      include: ["/dep"],
      maxIterations: 5,
      lm: " model ",
      subLm: " sub ",
      debug: true,
      fresh: true
    });
    expect(config.context).toBe("context");
    expect(config.include).toEqual(["/dep"]);
    expect(config.maxIterations).toBe(5);
    expect(config.lm).toBe("model");
    expect(config.subLm).toBe("sub");
    expect(config.debug).toBe(true);
    expect(config.fresh).toBe(true);
  });

  it("uses resume as sessionId when provided", () => {
    const config = buildConfig({
      task: "task",
      workspace: "/ws",
      resume: "existing-session"
    });
    expect(config.sessionId).toBe("existing-session");
    expect(config.resume).toBe("existing-session");
  });

  it("throws on invalid maxIterations (0)", () => {
    expect(() => buildConfig({ task: "t", workspace: "/ws", maxIterations: 0 })).toThrow(
      "maxIterations must be a positive integer"
    );
  });

  it("throws on invalid maxIterations (negative)", () => {
    expect(() => buildConfig({ task: "t", workspace: "/ws", maxIterations: -1 })).toThrow(
      "maxIterations must be a positive integer"
    );
  });

  it("throws on non-integer maxIterations", () => {
    expect(() => buildConfig({ task: "t", workspace: "/ws", maxIterations: 1.5 })).toThrow(
      "maxIterations must be a positive integer"
    );
  });

  it("throws on fresh + ephemeral", () => {
    expect(() => buildConfig({ task: "t", workspace: "/ws", fresh: true, ephemeral: true })).toThrow(
      "Use either fresh or ephemeral"
    );
  });
});

describe("extractFallbackResponse", () => {
  it("returns last stdout line from iterations", () => {
    const iterations: RLMIteration[] = [
      { index: 1, reasoning: "", code: "", result: { stdout: "line1\nline2", stderr: "", exitCode: 0, durationMs: 0, killed: false, error: null }, submitted: false, actionError: null },
      { index: 2, reasoning: "", code: "", result: { stdout: "final", stderr: "", exitCode: 0, durationMs: 0, killed: false, error: null }, submitted: false, actionError: null }
    ];
    expect(extractFallbackResponse(iterations)).toBe("final");
  });

  it("returns default message when no stdout found", () => {
    expect(extractFallbackResponse([])).toBe("Max iterations reached without a SUBMIT call.");
  });

  it("returns default message when all stdouts are empty", () => {
    const iterations: RLMIteration[] = [
      { index: 1, reasoning: "", code: "", result: { stdout: "", stderr: "", exitCode: 0, durationMs: 0, killed: false, error: null }, submitted: false, actionError: null }
    ];
    expect(extractFallbackResponse(iterations)).toBe("Max iterations reached without a SUBMIT call.");
  });

  it("skips iterations with null result", () => {
    const iterations: RLMIteration[] = [
      { index: 1, reasoning: "", code: "", result: null, submitted: false, actionError: null },
      { index: 2, reasoning: "", code: "", result: { stdout: "found", stderr: "", exitCode: 0, durationMs: 0, killed: false, error: null }, submitted: false, actionError: null }
    ];
    expect(extractFallbackResponse(iterations)).toBe("found");
  });
});

describe("extractFallbackChangedFiles", () => {
  it("extracts changed files from stdout patterns", () => {
    const iterations: RLMIteration[] = [
      { index: 1, reasoning: "", code: "", result: { stdout: "changed: src/a.ts\nmodified: src/b.ts", stderr: "", exitCode: 0, durationMs: 0, killed: false, error: null }, submitted: false, actionError: null }
    ];
    const files = extractFallbackChangedFiles(iterations);
    expect(files).toContain("src/a.ts");
    expect(files).toContain("src/b.ts");
  });

  it("extracts wrote patterns", () => {
    const iterations: RLMIteration[] = [
      { index: 1, reasoning: "", code: "", result: { stdout: 'wrote: "src/c.ts"', stderr: "", exitCode: 0, durationMs: 0, killed: false, error: null }, submitted: false, actionError: null }
    ];
    expect(extractFallbackChangedFiles(iterations)).toContain("src/c.ts");
  });

  it("returns empty array when no patterns found", () => {
    const iterations: RLMIteration[] = [
      { index: 1, reasoning: "", code: "", result: { stdout: "no patterns here", stderr: "", exitCode: 0, durationMs: 0, killed: false, error: null }, submitted: false, actionError: null }
    ];
    expect(extractFallbackChangedFiles(iterations)).toEqual([]);
  });

  it("returns empty array for empty iterations", () => {
    expect(extractFallbackChangedFiles([])).toEqual([]);
  });

  it("deduplicates files across iterations", () => {
    const iterations: RLMIteration[] = [
      { index: 1, reasoning: "", code: "", result: { stdout: "changed: src/a.ts", stderr: "", exitCode: 0, durationMs: 0, killed: false, error: null }, submitted: false, actionError: null },
      { index: 2, reasoning: "", code: "", result: { stdout: "modified: src/a.ts", stderr: "", exitCode: 0, durationMs: 0, killed: false, error: null }, submitted: false, actionError: null }
    ];
    expect(extractFallbackChangedFiles(iterations)).toEqual(["src/a.ts"]);
  });
});

function makeLLMResponse(content: string): LLMResponse {
  return { content, usage: { input_tokens: 10, output_tokens: 5, cost: 0.001 }, model: "test" };
}

describe("runRlmLoop", () => {
  it("runs a successful loop with SUBMIT", async () => {
    const ws = makeTempWorkspace();
    try {
      const submitContent = `{
        "reasoning": "done"
      }
\`\`\`python
SUBMIT(response="task complete", changed_files=["src/result.ts"])
\`\`\``;
      const llmClient = {
        chat: vi.fn(async () => makeLLMResponse(submitContent))
      } as unknown as LlmClient;
      const executor = new CodeExecutor({ workspace: ws });

      const run = await runRlmLoop(
        { task: "do it", workspace: ws },
        { llmClient, executor }
      );
      expect(run.result.status).toBe("succeeded");
      expect(run.result.response).toBe("task complete");
      expect(run.result.changed_files).toEqual(["src/result.ts"]);
      expect(run.result.usage).not.toBeNull();
      expect(run.result.usage?.input_tokens).toBe(10);
      expect(run.result.usage?.iterations).toBe(1);
      expect(run.logs).toContain("[submit]");
    } finally {
      cleanupDir(ws);
    }
  });

  it("runs iterations with code execution then SUBMIT", async () => {
    const ws = makeTempWorkspace();
    try {
      const responses = [
        `{
          "reasoning": "check files"
        }
\`\`\`python
import os
print("listing")
\`\`\``,
        `{
          "reasoning": "done"
        }
\`\`\`python
SUBMIT(response="done", changed_files=[])
\`\`\``
      ];
      let callIdx = 0;
      const llmClient = {
        chat: vi.fn(async () => makeLLMResponse(responses[callIdx++] ?? ""))
      } as unknown as LlmClient;
      const executor = new CodeExecutor({ workspace: ws });

      const run = await runRlmLoop(
        { task: "explore", workspace: ws },
        { llmClient, executor, onProgress: vi.fn() }
      );
      expect(run.result.status).toBe("succeeded");
      expect(llmClient.chat).toHaveBeenCalledTimes(2);
      expect(run.logs).toContain("[exec]");
      expect(run.logs).toContain("[stdout]");
    } finally {
      cleanupDir(ws);
    }
  });

  it("handles shell language execution", async () => {
    const ws = makeTempWorkspace();
    try {
      const responses = [
        `{
          "reasoning": "run shell",
          "language": "shell"
        }
\`\`\`bash
echo "hello from shell"
\`\`\``,
        `{
          "reasoning": "done"
        }
\`\`\`python
SUBMIT(response="shell done", changed_files=[])
\`\`\``
      ];
      let callIdx = 0;
      const llmClient = {
        chat: vi.fn(async () => makeLLMResponse(responses[callIdx++] ?? ""))
      } as unknown as LlmClient;
      const executor = new CodeExecutor({ workspace: ws });

      const run = await runRlmLoop(
        { task: "shell task", workspace: ws },
        { llmClient, executor }
      );
      expect(run.result.status).toBe("succeeded");
      expect(run.result.response).toBe("shell done");
      expect(run.logs).toContain("[exec]");
    } finally {
      cleanupDir(ws);
    }
  });

  it("handles LLM errors", async () => {
    const ws = makeTempWorkspace();
    try {
      const llmClient = {
        chat: vi.fn(async () => { throw new Error("LLM down"); })
      } as unknown as LlmClient;
      const executor = new CodeExecutor({ workspace: ws });

      const run = await runRlmLoop(
        { task: "task", workspace: ws },
        { llmClient, executor }
      );
      expect(run.result.status).toBe("failed");
      expect(run.result.error).toBe("LLM down");
      expect(run.logs).toContain("[LLM error]");
    } finally {
      cleanupDir(ws);
    }
  });

  it("handles parse errors and continues", async () => {
    const ws = makeTempWorkspace();
    try {
      const responses = [
        "not valid json or code block at all just plain text",
        `{
          "reasoning": "done"
        }
\`\`\`python
SUBMIT(response="recovered", changed_files=[])
\`\`\``
      ];
      let callIdx = 0;
      const llmClient = {
        chat: vi.fn(async () => makeLLMResponse(responses[callIdx++] ?? ""))
      } as unknown as LlmClient;
      const executor = new CodeExecutor({ workspace: ws });

      const run = await runRlmLoop(
        { task: "task", workspace: ws, maxIterations: 5 },
        { llmClient, executor }
      );
      expect(run.result.status).toBe("succeeded");
      expect(run.result.response).toBe("recovered");
      expect(llmClient.chat).toHaveBeenCalledTimes(2);
    } finally {
      cleanupDir(ws);
    }
  });

  it("handles execution errors and continues", async () => {
    const ws = makeTempWorkspace();
    try {
      const responses = [
        `{
          "reasoning": "bad code"
        }
\`\`\`python
import nonexistent_module_xyz
\`\`\``,
        `{
          "reasoning": "done"
        }
\`\`\`python
SUBMIT(response="recovered", changed_files=[])
\`\`\``
      ];
      let callIdx = 0;
      const llmClient = {
        chat: vi.fn(async () => makeLLMResponse(responses[callIdx++] ?? ""))
      } as unknown as LlmClient;
      const executor = new CodeExecutor({ workspace: ws });

      const run = await runRlmLoop(
        { task: "task", workspace: ws, maxIterations: 5 },
        { llmClient, executor }
      );
      expect(run.result.status).toBe("succeeded");
      expect(run.logs).toContain("[exec]");
    } finally {
      cleanupDir(ws);
    }
  });

  it("reaches max_iterations when no SUBMIT", async () => {
    const ws = makeTempWorkspace();
    try {
      const llmClient = {
        chat: vi.fn(async () => makeLLMResponse(`{
          "reasoning": "keep going"
        }
\`\`\`python
print("still working")
\`\`\``))
      } as unknown as LlmClient;
      const executor = new CodeExecutor({ workspace: ws });

      const run = await runRlmLoop(
        { task: "task", workspace: ws, maxIterations: 2 },
        { llmClient, executor }
      );
      expect(run.result.status).toBe("max_iterations");
      expect(run.result.error).toBe(MAX_ITERATIONS_ERROR);
      expect(run.result.response).toBeTruthy();
      expect(llmClient.chat).toHaveBeenCalledTimes(2);
    } finally {
      cleanupDir(ws);
    }
  });

  it("handles abort signal before first iteration", async () => {
    const ws = makeTempWorkspace();
    try {
      const controller = new AbortController();
      controller.abort();
      const llmClient = {
        chat: vi.fn(async () => makeLLMResponse("anything"))
      } as unknown as LlmClient;
      const executor = new CodeExecutor({ workspace: ws });

      const run = await runRlmLoop(
        { task: "task", workspace: ws, maxIterations: 5 },
        { llmClient, executor, signal: controller.signal }
      );
      expect(run.result.status).toBe("interrupted");
      expect(run.result.error).toBe(INTERRUPTED_ERROR);
      expect(llmClient.chat).not.toHaveBeenCalled();
    } finally {
      cleanupDir(ws);
    }
  });

  it("handles abort signal mid-loop", async () => {
    const ws = makeTempWorkspace();
    try {
      const controller = new AbortController();
      const responses = [
        `{
          "reasoning": "step 1"
        }
\`\`\`python
print("step 1")
\`\`\``,
        `{
          "reasoning": "step 2"
        }
\`\`\`python
SUBMIT(response="done", changed_files=[])
\`\`\``
      ];
      let callIdx = 0;
      const llmClient = {
        chat: vi.fn(async () => {
          const r = makeLLMResponse(responses[callIdx++] ?? "");
          if (callIdx === 1) controller.abort();
          return r;
        })
      } as unknown as LlmClient;
      const executor = new CodeExecutor({ workspace: ws });

      const run = await runRlmLoop(
        { task: "task", workspace: ws, maxIterations: 5 },
        { llmClient, executor, signal: controller.signal }
      );
      expect(run.result.status).toBe("interrupted");
    } finally {
      cleanupDir(ws);
    }
  });

  it("calls onProgress with iteration messages", async () => {
    const ws = makeTempWorkspace();
    try {
      const onProgress = vi.fn();
      const submitContent = `{
          "reasoning": "done"
        }
\`\`\`python
SUBMIT(response="done", changed_files=[])
\`\`\``;
      const llmClient = {
        chat: vi.fn(async () => makeLLMResponse(submitContent))
      } as unknown as LlmClient;
      const executor = new CodeExecutor({ workspace: ws });

      await runRlmLoop(
        { task: "task", workspace: ws },
        { llmClient, executor, onProgress }
      );
      expect(onProgress).toHaveBeenCalledWith(expect.stringContaining("Starting RLM loop"));
      expect(onProgress).toHaveBeenCalledWith(expect.stringContaining("Iteration 1/30"));
    } finally {
      cleanupDir(ws);
    }
  });

  it("uses custom executor when provided", async () => {
    const ws = makeTempWorkspace();
    try {
      const submitContent = `{
          "reasoning": "done"
        }
\`\`\`python
SUBMIT(response="done", changed_files=[])
\`\`\``;
      const llmClient = {
        chat: vi.fn(async () => makeLLMResponse(submitContent))
      } as unknown as LlmClient;
      const customExecutor = {
        execute: vi.fn(async () => ({
          stdout: "custom",
          stderr: "",
          exitCode: 0,
          durationMs: 5,
          killed: false,
          error: null
        })),
        shutdown: vi.fn()
      } as unknown as CodeExecutor;

      await runRlmLoop(
        { task: "task", workspace: ws },
        { llmClient, executor: customExecutor }
      );
      expect(customExecutor.execute).not.toHaveBeenCalled();
    } finally {
      cleanupDir(ws);
    }
  });

  it("resumes an existing session", async () => {
    const ws = makeTempWorkspace();
    try {
      const submitContent = `{
          "reasoning": "done"
        }
\`\`\`python
SUBMIT(response="resumed", changed_files=[])
\`\`\``;
      const llmClient = {
        chat: vi.fn(async () => makeLLMResponse(submitContent))
      } as unknown as LlmClient;
      const executor = new CodeExecutor({ workspace: ws });

      const run = await runRlmLoop(
        { task: "task", workspace: ws, resume: "existing-session-id" },
        { llmClient, executor }
      );
      expect(run.result.session_id).toBe("existing-session-id");
    } finally {
      cleanupDir(ws);
    }
  });

  it("truncates logs when they exceed 100KB", async () => {
    const ws = makeTempWorkspace();
    try {
      const responses: string[] = [];
      for (let i = 0; i < 700; i++) {
        responses.push(`{
          "reasoning": "iteration ${i}"
        }
\`\`\`python
print("step ${i}")
\`\`\``);
      }
      responses.push(`{
          "reasoning": "done"
        }
\`\`\`python
SUBMIT(response="done", changed_files=[])
\`\`\``);
      let callIdx = 0;
      const llmClient = {
        chat: vi.fn(async () => makeLLMResponse(responses[callIdx++] ?? ""))
      } as unknown as LlmClient;
      const mockExecutor = {
        execute: vi.fn(async () => ({
          stdout: "x".repeat(200),
          stderr: "",
          exitCode: 0,
          durationMs: 1,
          killed: false,
          error: null
        })),
        shutdown: vi.fn()
      } as unknown as CodeExecutor;

      const run = await runRlmLoop(
        { task: "task", workspace: ws, maxIterations: 800 },
        { llmClient, executor: mockExecutor }
      );
      expect(run.logsTruncated).toBe(true);
    } finally {
      cleanupDir(ws);
    }
  });

  it("returns null usage when no tokens consumed", async () => {
    const ws = makeTempWorkspace();
    try {
      const llmClient = {
        chat: vi.fn(async () => { throw new Error("fail"); })
      } as unknown as LlmClient;
      const executor = new CodeExecutor({ workspace: ws });

      const run = await runRlmLoop(
        { task: "task", workspace: ws },
        { llmClient, executor }
      );
      expect(run.result.usage).toBeNull();
    } finally {
      cleanupDir(ws);
    }
  });

  it("handles parseAction throw with invalid JSON escape", async () => {
    const ws = makeTempWorkspace();
    try {
      const responses = [
        // Invalid JSON escape \x in reasoning field causes JSON.parse to throw in extractField
        '{"reasoning": "bad\\xescape"}',
        `{
          "reasoning": "done"
        }
\`\`\`python
SUBMIT(response="recovered", changed_files=[])
\`\`\``
      ];
      let callIdx = 0;
      const llmClient = {
        chat: vi.fn(async () => makeLLMResponse(responses[callIdx++] ?? ""))
      } as unknown as LlmClient;
      const executor = new CodeExecutor({ workspace: ws });

      const run = await runRlmLoop(
        { task: "task", workspace: ws, maxIterations: 5 },
        { llmClient, executor }
      );
      expect(run.result.status).toBe("succeeded");
      expect(run.logs).toContain("[parse error]");
    } finally {
      cleanupDir(ws);
    }
  });

  it("handles executor throw and continues", async () => {
    const ws = makeTempWorkspace();
    try {
      const responses = [
        `{
          "reasoning": "step 1"
        }
\`\`\`python
print("hello")
\`\`\``,
        `{
          "reasoning": "done"
        }
\`\`\`python
SUBMIT(response="done", changed_files=[])
\`\`\``
      ];
      let callIdx = 0;
      const llmClient = {
        chat: vi.fn(async () => makeLLMResponse(responses[callIdx++] ?? ""))
      } as unknown as LlmClient;
      const throwingExecutor = {
        execute: vi.fn(async () => { throw new Error("executor crashed"); }),
        shutdown: vi.fn()
      } as unknown as CodeExecutor;

      const run = await runRlmLoop(
        { task: "task", workspace: ws, maxIterations: 5 },
        { llmClient, executor: throwingExecutor }
      );
      expect(run.result.status).toBe("succeeded");
      expect(run.logs).toContain("[exec error]");
      expect(run.logs).toContain("executor crashed");
    } finally {
      cleanupDir(ws);
    }
  });

  it("extractFallbackResponse handles sparse iterations array", () => {
    const iterations: RLMIteration[] = [];
    iterations[0] = undefined as unknown as RLMIteration;
    iterations[1] = { index: 2, reasoning: "", code: "", result: { stdout: "found", stderr: "", exitCode: 0, durationMs: 0, killed: false, error: null }, submitted: false, actionError: null };
    expect(extractFallbackResponse(iterations)).toBe("found");
  });

  it("extractFallbackResponse handles empty stdout line", () => {
    const iterations: RLMIteration[] = [
      { index: 1, reasoning: "", code: "", result: { stdout: "  \n  ", stderr: "", exitCode: 0, durationMs: 0, killed: false, error: null }, submitted: false, actionError: null }
    ];
    // trim() makes "  \n  " -> "", split -> [""], last line is ""
    expect(extractFallbackResponse(iterations)).toBe("");
  });

  it("extractFallbackChangedFiles skips empty trimmed entries", () => {
    const iterations: RLMIteration[] = [
      { index: 1, reasoning: "", code: "", result: { stdout: 'changed: ""', stderr: "", exitCode: 0, durationMs: 0, killed: false, error: null }, submitted: false, actionError: null }
    ];
    expect(extractFallbackChangedFiles(iterations)).toEqual([]);
  });

  it("handles non-Error throw from LLM chat", async () => {
    const ws = makeTempWorkspace();
    try {
      const llmClient = {
        chat: vi.fn(async () => { throw "string error"; })
      } as unknown as LlmClient;
      const executor = new CodeExecutor({ workspace: ws });

      const run = await runRlmLoop(
        { task: "task", workspace: ws },
        { llmClient, executor }
      );
      expect(run.result.status).toBe("failed");
      expect(run.result.error).toBe("string error");
    } finally {
      cleanupDir(ws);
    }
  });

  it("handles non-Error throw from executor", async () => {
    const ws = makeTempWorkspace();
    try {
      const responses = [
        `{
          "reasoning": "step 1"
        }
\`\`\`python
print("hello")
\`\`\``,
        `{
          "reasoning": "done"
        }
\`\`\`python
SUBMIT(response="done", changed_files=[])
\`\`\``
      ];
      let callIdx = 0;
      const llmClient = {
        chat: vi.fn(async () => makeLLMResponse(responses[callIdx++] ?? ""))
      } as unknown as LlmClient;
      const throwingExecutor = {
        execute: vi.fn(async () => { throw 42; }),
        shutdown: vi.fn()
      } as unknown as CodeExecutor;

      const run = await runRlmLoop(
        { task: "task", workspace: ws, maxIterations: 5 },
        { llmClient, executor: throwingExecutor }
      );
      expect(run.result.status).toBe("succeeded");
      expect(run.logs).toContain("[exec error]");
      expect(run.logs).toContain("42");
    } finally {
      cleanupDir(ws);
    }
  });

  it("extractFallbackChangedFiles handles null result iterations", () => {
    const iterations: RLMIteration[] = [
      { index: 1, reasoning: "", code: "", result: null, submitted: false, actionError: null }
    ];
    expect(extractFallbackChangedFiles(iterations)).toEqual([]);
  });

  it("creates LlmClient with model from config.lm when no llmClient provided", async () => {
    const ws = makeTempWorkspace();
    const origEnv = { ...process.env };
    process.env.OPENROUTER_API_KEY = "test-key";
    const origFetch = global.fetch;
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
    try {
      const run = await runRlmLoop(
        { task: "task", workspace: ws, lm: "custom-model" },
        { executor: new CodeExecutor({ workspace: ws }) }
      );
      expect(run.result.status).toBe("succeeded");
    } finally {
      process.env = origEnv;
      global.fetch = origFetch;
      cleanupDir(ws);
    }
  });

  it("uses default LlmClient when none provided", async () => {
    const ws = makeTempWorkspace();
    try {
      // This will fail because no API key, but we test the path
      await expect(
        runRlmLoop({ task: "task", workspace: ws })
      ).rejects.toThrow();
    } finally {
      cleanupDir(ws);
    }
  });
});
