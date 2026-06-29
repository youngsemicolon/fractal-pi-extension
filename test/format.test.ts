import { existsSync, readFileSync, rmSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  formatChangedFiles,
  formatFractalRun,
  formatStatus,
  formatUsage,
  renderRun,
  writeTempOutput
} from "../src/format.ts";
import { makeRun } from "./helpers.ts";

describe("format helpers", () => {
  it("formats statuses, changed files, and usage branches", () => {
    expect(formatStatus("succeeded")).toBe("succeeded");
    expect(formatStatus("max_iterations")).toBe("max iterations reached");
    expect(formatStatus("failed")).toBe("failed");
    expect(formatStatus("interrupted")).toBe("interrupted");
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
      makeRun({ status: "failed", usage: null, error: "bad", changed_files: [] }, { logs: "stderr detail", logsTruncated: true })
    );
    expect(failed).toContain("Fractal status: failed");
    expect(failed).toContain("Error: bad");
    expect(failed).toContain("Diagnostics:\nstderr detail\n[logs truncated]");
    expect(renderRun(makeRun({ status: "failed" }, { logs: "plain logs" }))).toContain(
      "Diagnostics:\nplain logs"
    );
    expect(renderRun(makeRun({ status: "succeeded" }, { logs: "some logs" }))).not.toContain("Diagnostics:");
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

  it("writeTempOutput creates a temp file and returns its path", () => {
    const path = writeTempOutput("hello world");
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, "utf8")).toBe("hello world");
    rmSync(path);
  });
});
