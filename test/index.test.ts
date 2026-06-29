import { describe, expect, it } from "vitest";
import fractalExtension, { FRACTAL_TOOL_NAME } from "../src/index.ts";
import type { FractalToolDetails } from "../src/types.ts";
import { makeTempWorkspace, cleanupDir, makeRun } from "./helpers.ts";
import { beforeEach, afterEach } from "vitest";

let origEnv: NodeJS.ProcessEnv;

beforeEach(() => {
  origEnv = { ...process.env };
  process.env.OPENROUTER_API_KEY = "test-key";
});

afterEach(() => {
  process.env = origEnv;
});

describe("fractalExtension", () => {
  it("registers the Fractal tool with correct metadata", () => {
    let registered: any;
    fractalExtension({ registerTool: (tool: any) => (registered = tool) } as any);
    expect(registered.name).toBe(FRACTAL_TOOL_NAME);
    expect(registered.label).toBe("Fractal RLM");
    expect(registered.executionMode).toBe("sequential");
    expect(registered.promptGuidelines).toHaveLength(3);
    expect(registered.promptSnippet).toBeTruthy();
    expect(registered.description).toContain("Recursive Language Model");
  });

  it("registers only once per call", () => {
    let count = 0;
    fractalExtension({ registerTool: () => count++ } as any);
    expect(count).toBe(1);
  });

  it("executes through the default runner and returns formatted result", async () => {
    let registered: any;
    fractalExtension({ registerTool: (tool: any) => (registered = tool) } as any);

    const workspace = makeTempWorkspace();
    const origFetch = global.fetch;
    // Mock fetch to return a SUBMIT response immediately
    global.fetch = async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: '```python\nSUBMIT(response="done", changed_files=[])\n```' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 }
        }),
        text: async () => ""
      }) as unknown as Response;
    try {
      const result = await registered.execute(
        "call-1",
        { task: "registered tool task", workspace },
        undefined,
        undefined,
        { cwd: workspace }
      );
      const details = result.details as FractalToolDetails;
      expect(details.result.workspace).toBe(workspace);
      expect(details.result.status).toBeTruthy();
      expect(result.content[0].type).toBe("text");
    } finally {
      global.fetch = origFetch;
      cleanupDir(workspace);
    }
  });

  it("defaults workspace to ctx.cwd when not provided", async () => {
    let registered: any;
    fractalExtension({ registerTool: (tool: any) => (registered = tool) } as any);

    const workspace = makeTempWorkspace();
    const origFetch = global.fetch;
    global.fetch = async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: '```python\nSUBMIT(response="done", changed_files=[])\n```' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 }
        }),
        text: async () => ""
      }) as unknown as Response;
    try {
      const result = await registered.execute(
        "call-2",
        { task: "no workspace param" },
        undefined,
        undefined,
        { cwd: workspace }
      );
      const details = result.details as FractalToolDetails;
      expect(details.result.workspace).toBe(workspace);
    } finally {
      global.fetch = origFetch;
      cleanupDir(workspace);
    }
  });
});
