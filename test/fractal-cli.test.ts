import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  buildFractalArgs,
  buildFractalMessage,
  FractalCliError,
  parseCommandArgs,
  parseHeadlessResult,
  resolveFractalCommand,
  runFractalHeadless
} from "../src/fractal-cli.ts";
import type { FractalRunRequest } from "../src/types.ts";
import { fakeFractalEnv, makeTempDir, writeFakeFractalScript } from "./helpers.ts";

const baseRequest = (workspace = makeTempDir()): FractalRunRequest => ({
  task: "inspect the project",
  workspace
});

const validResult = () => ({
  session_id: "s",
  workspace: "/work",
  status: "succeeded",
  response: "done",
  changed_files: ["a.ts"],
  usage: {
    input_tokens: 1,
    output_tokens: 2,
    cost: 0.25,
    duration_ms: 3,
    iterations: 4,
    context_tokens: 5
  },
  error: null
});

describe("Fractal CLI helpers", () => {
  it("builds prompt text with optional Fractal stdin context", () => {
    expect(buildFractalMessage("task")).toBe("task");
    expect(buildFractalMessage("task", "  logs  ")).toBe(
      "task\n\n<Fractal stdin context>\nlogs\n</Fractal stdin context>"
    );
  });

  it("parses command args from empty, whitespace, and JSON array forms", () => {
    expect(parseCommandArgs(undefined)).toEqual([]);
    expect(parseCommandArgs("  alpha   beta ")).toEqual(["alpha", "beta"]);
    expect(parseCommandArgs('["uvx","fractal-rlm"]')).toEqual(["uvx", "fractal-rlm"]);
    expect(() => parseCommandArgs('["ok", 1]')).toThrow(FractalCliError);
  });

  it("resolves command environment with precedence and defaults", () => {
    expect(resolveFractalCommand({}).command).toBe("fractal");
    expect(
      resolveFractalCommand({
        FRACTAL_COMMAND: "legacy",
        FRACTAL_PI_COMMAND: "preferred",
        FRACTAL_PI_COMMAND_ARGS: "one two"
      })
    ).toEqual({ command: "preferred", baseArgs: ["one", "two"] });
    expect(resolveFractalCommand({ FRACTAL_COMMAND: "legacy", FRACTAL_ARGS: "old" })).toEqual({
      command: "legacy",
      baseArgs: ["old"]
    });
  });

  it("builds minimal and full Fractal headless args", () => {
    expect(buildFractalArgs(baseRequest("/repo"))).toEqual(["-p", "-", "--json", "--quiet", "--workspace", "/repo"]);
    expect(
      buildFractalArgs({
        task: "task",
        workspace: "/repo",
        resume: " session ",
        maxIterations: 7,
        lm: " main ",
        subLm: " sub ",
        include: [" /dep ", ""],
        debug: true,
        fresh: true
      })
    ).toEqual([
      "-p",
      "-",
      "--json",
      "--quiet",
      "--workspace",
      "/repo",
      "--resume",
      "session",
      "--max-iterations",
      "7",
      "--lm",
      "main",
      "--sub-lm",
      "sub",
      "--include",
      "/dep",
      "--debug",
      "--fresh"
    ]);
    expect(buildFractalArgs({ task: "task", workspace: "/repo", ephemeral: true })).toContain("--ephemeral");
  });

  it("rejects incompatible sandbox flags and invalid iteration limits", () => {
    expect(() => buildFractalArgs({ task: "task", workspace: "/repo", fresh: true, ephemeral: true })).toThrow(
      "Use either fresh or ephemeral"
    );
    expect(() => buildFractalArgs({ task: "task", workspace: "/repo", maxIterations: 0 })).toThrow(
      "positive integer"
    );
    expect(() => buildFractalArgs({ task: "task", workspace: "/repo", maxIterations: 1.2 })).toThrow(
      "positive integer"
    );
  });
});

describe("Fractal JSON parsing", () => {
  it("parses valid Fractal headless results with usage object and null usage", () => {
    expect(parseHeadlessResult(JSON.stringify(validResult()))).toEqual(validResult());
    const failed = { ...validResult(), status: "failed", usage: null, error: "bad" };
    expect(parseHeadlessResult(JSON.stringify(failed))).toEqual(failed);
  });

  it.each([
    ["", "no JSON"],
    ["not-json", "valid JSON"],
    [JSON.stringify(null), "must be an object"],
    [JSON.stringify([]), "must be an object"],
    [JSON.stringify({ ...validResult(), status: "unknown" }), "status"],
    [JSON.stringify({ ...validResult(), session_id: 1 }), "session_id"],
    [JSON.stringify({ ...validResult(), changed_files: ["ok", 1] }), "changed_files"],
    [JSON.stringify({ ...validResult(), usage: "bad" }), "usage"],
    [
      JSON.stringify({ ...validResult(), usage: { ...validResult().usage, input_tokens: "bad" } }),
      "usage.input_tokens"
    ],
    [JSON.stringify({ ...validResult(), error: 1 }), "error"]
  ])("rejects invalid Fractal JSON %#", (stdout, message) => {
    expect(() => parseHeadlessResult(stdout)).toThrow(message);
  });
});

describe("runFractalHeadless", () => {
  it("runs the configured command, passes prompt through stdin, and parses JSON", async () => {
    const script = writeFakeFractalScript();
    const workspace = makeTempDir();
    const run = await runFractalHeadless(
      { ...baseRequest(workspace), context: "extra context" },
      { env: fakeFractalEnv(script), spawnFn: (command, args, options) => spawn(command, args, options) }
    );
    expect(run.command).toBe(process.execPath);
    expect(run.args.slice(0, 2)).toEqual([script, "ok"]);
    expect(run.exitCode).toBe(0);
    expect(run.result.response).toContain("inspect the project");
    expect(run.result.response).toContain("extra context");
  });

  it("returns structured failed results from Fractal non-zero exits", async () => {
    const script = writeFakeFractalScript();
    const workspace = makeTempDir();
    const run = await runFractalHeadless(baseRequest(workspace), {
      env: fakeFractalEnv(script, "failed")
    });
    expect(run.exitCode).toBe(1);
    expect(run.result.status).toBe("failed");
    expect(run.result.error).toBe("model unavailable");
    expect(run.stderr).toBe("diagnostic line");
  });

  it("tracks truncated stderr without losing parseable JSON stdout", async () => {
    const script = writeFakeFractalScript();
    const workspace = makeTempDir();
    const run = await runFractalHeadless(baseRequest(workspace), {
      env: fakeFractalEnv(script, "stderr-big"),
      outputLimitBytes: 4096
    });
    expect(run.stderrTruncated).toBe(false);

    const truncated = await runFractalHeadless(baseRequest(workspace), {
      env: fakeFractalEnv(script, "stderr-big"),
      outputLimitBytes: 512
    });
    expect(truncated.stderrTruncated).toBe(true);
    expect(truncated.result.status).toBe("failed");
  });

  it("rejects invalid process output, impossible command starts, non-zero success, stdout overflow, and aborts", async () => {
    const script = writeFakeFractalScript();
    const workspace = makeTempDir();
    await expect(runFractalHeadless(baseRequest(workspace), { env: fakeFractalEnv(script, "nonjson") })).rejects.toThrow(
      "not valid JSON"
    );
    await expect(
      runFractalHeadless(baseRequest(workspace), { env: { FRACTAL_PI_COMMAND: "/definitely/missing/fractal" } })
    ).rejects.toThrow("Failed to start Fractal");
    await expect(
      runFractalHeadless(baseRequest(workspace), { env: fakeFractalEnv(script, "success-nonzero") })
    ).rejects.toThrow("non-zero");
    await expect(
      runFractalHeadless(baseRequest(workspace), { env: fakeFractalEnv(script, "big"), outputLimitBytes: 8 })
    ).rejects.toThrow("stdout exceeded");

    const controller = new AbortController();
    const promise = runFractalHeadless(baseRequest(workspace), {
      env: fakeFractalEnv(script, "slow"),
      signal: controller.signal
    });
    controller.abort();
    await expect(promise).rejects.toThrow("aborted");

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      runFractalHeadless(baseRequest(workspace), {
        env: fakeFractalEnv(script, "slow"),
        signal: preAborted.signal
      })
    ).rejects.toThrow("aborted");
  });
});
