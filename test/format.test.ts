import { existsSync, readFileSync, rmSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  formatChangedFiles,
  formatFractalRun,
  formatStatus,
  formatUsage,
  renderRun
} from "../src/format.ts";
import type { FractalRun } from "../src/types.ts";

const makeRun = (overrides: Partial<FractalRun["result"]> = {}, runOverrides: Partial<FractalRun> = {}): FractalRun => {
  const result = {
    session_id: "session-1",
    workspace: "/repo",
    status: "succeeded" as const,
    response: "final response",
    changed_files: ["src/a.ts"],
    usage: {
      input_tokens: 10,
      output_tokens: 3,
      cost: 0.5,
      duration_ms: 200,
      iterations: 2,
      context_tokens: 9
    },
    error: null,
    ...overrides
  };
  return {
    command: "fractal",
    args: ["-p", "-"],
    exitCode: 0,
    signal: null,
    stderr: "",
    stderrTruncated: false,
    result,
    ...runOverrides
  };
};

describe("format helpers", () => {
  it("formats statuses, changed files, and usage branches", () => {
    expect(formatStatus("succeeded")).toBe("succeeded");
    expect(formatStatus("max_iterations")).toBe("max iterations reached");
    expect(formatChangedFiles([])).toBe("Changed files: none");
    expect(formatChangedFiles(["a", "b"])).toBe("Changed files:\n- a\n- b");
    expect(formatUsage(null)).toBe("Usage: unavailable");
    expect(
      formatUsage({
        input_tokens: 1,
        output_tokens: 2,
        cost: 0.123456,
        duration_ms: 3,
        iterations: 4,
        context_tokens: 5
      })
    ).toBe("Usage: 4 iterations, 1 input tokens, 2 output tokens, 5 context tokens, 3 ms, $0.1235");
  });

  it("renders successful and failed runs with the right diagnostics", () => {
    expect(renderRun(makeRun({ session_id: "", workspace: "", changed_files: [], response: "" }))).toContain(
      "Session: (none)\nWorkspace: (unknown)"
    );
    expect(renderRun(makeRun()).trim()).not.toContain("Diagnostics:");

    const failed = renderRun(
      makeRun(
        { status: "failed", usage: null, error: "bad", changed_files: [] },
        { stderr: "stderr detail", stderrTruncated: true }
      )
    );
    expect(failed).toContain("Fractal status: failed");
    expect(failed).toContain("Error: bad");
    expect(failed).toContain("Diagnostics:\nstderr detail\n[stderr truncated]");
    expect(renderRun(makeRun({ status: "failed" }, { stderr: "plain stderr" }))).toContain(
      "Diagnostics:\nplain stderr"
    );
  });

  it("returns untruncated output or saves full output when truncated", () => {
    const normal = formatFractalRun(makeRun(), { maxBytes: 50_000 });
    expect(normal).toContain("final response");

    let saved = "";
    const truncated = formatFractalRun(makeRun({ response: "x".repeat(200) }), {
      maxBytes: 80,
      maxLines: 100,
      writeFullOutput: (content) => {
        saved = content;
        return "/tmp/custom-fractal-output.txt";
      }
    });
    expect(truncated).toContain("Output truncated");
    expect(truncated).toContain("/tmp/custom-fractal-output.txt");
    expect(saved).toContain("x".repeat(200));
  });

  it("uses the default temp-file writer for truncated output", () => {
    const truncated = formatFractalRun(makeRun({ response: "y".repeat(200) }), {
      maxBytes: 80,
      maxLines: 100
    });
    const match = truncated.match(/Full output saved to: (\/tmp\/fractal-pi-[^\]]+\.txt)/);
    expect(match?.[1]).toBeTruthy();
    const path = match?.[1] ?? "";
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, "utf8")).toContain("y".repeat(200));
    rmSync(path);
  });
});
