import { describe, expect, it } from "vitest";
import fractalExtension, { FRACTAL_TOOL_NAME } from "../src/index.ts";
import type { FractalToolDetails } from "../src/types.ts";
import { fakeFractalEnv, makeTempDir, writeFakeFractalScript } from "./helpers.ts";

describe("fractalExtension", () => {
  it("registers the Fractal tool and executes through the default runner", async () => {
    let registered: any;
    fractalExtension({ registerTool: (tool: any) => (registered = tool) } as any);
    expect(registered.name).toBe(FRACTAL_TOOL_NAME);
    expect(registered.executionMode).toBe("sequential");
    expect(registered.promptGuidelines).toHaveLength(3);

    const script = writeFakeFractalScript();
    const previousCommand = process.env.FRACTAL_PI_COMMAND;
    const previousArgs = process.env.FRACTAL_PI_COMMAND_ARGS;
    const env = fakeFractalEnv(script);
    process.env.FRACTAL_PI_COMMAND = env.FRACTAL_PI_COMMAND;
    process.env.FRACTAL_PI_COMMAND_ARGS = env.FRACTAL_PI_COMMAND_ARGS;
    try {
      const workspace = makeTempDir();
      const result = await registered.execute(
        "call-1",
        { task: "registered tool task" },
        undefined,
        undefined,
        { cwd: workspace }
      );
      const details = result.details as FractalToolDetails;
      expect(details.command).toBe(process.execPath);
      expect(details.result.response).toContain("registered tool task");
      expect(result.content[0].text).toContain("Fractal status: succeeded");
    } finally {
      if (previousCommand === undefined) delete process.env.FRACTAL_PI_COMMAND;
      else process.env.FRACTAL_PI_COMMAND = previousCommand;
      if (previousArgs === undefined) delete process.env.FRACTAL_PI_COMMAND_ARGS;
      else process.env.FRACTAL_PI_COMMAND_ARGS = previousArgs;
    }
  });
});
