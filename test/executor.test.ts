import { describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import {
  CodeExecutor,
  ExecutorError,
  DEFAULT_EXECUTION_TIMEOUT_MS,
  DEFAULT_OUTPUT_LIMIT_BYTES,
  truncateOutput
} from "../src/executor.ts";

describe("constants", () => {
  it("exports expected defaults", () => {
    expect(DEFAULT_EXECUTION_TIMEOUT_MS).toBe(30_000);
    expect(DEFAULT_OUTPUT_LIMIT_BYTES).toBe(1024 * 1024);
  });
});

describe("ExecutorError", () => {
  it("carries message and details", () => {
    const err = new ExecutorError("boom", { code: 1 });
    expect(err.message).toBe("boom");
    expect(err.details).toEqual({ code: 1 });
    expect(err.name).toBe("ExecutorError");
    expect(err).toBeInstanceOf(Error);
  });
});

describe("truncateOutput", () => {
  it("returns content unchanged when under limit", () => {
    expect(truncateOutput("hello", 100)).toEqual({ content: "hello", truncated: false });
  });

  it("truncates when over limit", () => {
    const result = truncateOutput("aabbccdd", 4);
    expect(result.truncated).toBe(true);
    expect(result.content).toHaveLength(4);
  });
});

function makeMockExecFile(
  implementations: Array<(file: string, args: readonly string[], opts: Record<string, unknown>, cb: (err: any, stdout: string, stderr: string) => void) => void>
) {
  let callIndex = 0;
  return vi.fn((file: string, args: readonly string[], opts: Record<string, unknown>, cb: (err: any, stdout: string, stderr: string) => void) => {
    const impl = implementations[callIndex] ?? implementations[implementations.length - 1]!;
    callIndex++;
    impl!(file, args, opts, cb);
  });
}

describe("CodeExecutor", () => {
  it("uses default values when not provided", () => {
    const ex = new CodeExecutor({ workspace: "/tmp" });
    expect(ex).toBeInstanceOf(CodeExecutor);
  });

  it("executes python code successfully", async () => {
    const mockExec = makeMockExecFile([
      (_f, _a, _o, cb) => cb(null, "python output", "")
    ]);
    const ex = new CodeExecutor({ workspace: "/tmp", execFileFn: mockExec });
    const result = await ex.execute("print('hello')", "python");
    expect(result.stdout).toBe("python output");
    expect(result.exitCode).toBe(0);
    expect(result.error).toBeNull();
    expect(result.killed).toBe(false);
  });

  it("executes shell code successfully", async () => {
    const mockExec = makeMockExecFile([
      (_f, _a, _o, cb) => cb(null, "shell output", "")
    ]);
    const ex = new CodeExecutor({ workspace: "/tmp", execFileFn: mockExec });
    const result = await ex.execute("echo hello", "shell");
    expect(result.stdout).toBe("shell output");
    expect(result.exitCode).toBe(0);
  });

  it("handles non-zero exit with error", async () => {
    const mockExec = makeMockExecFile([
      (_f, _a, _o, cb) => cb(new Error("command failed") as any, "", "error output")
    ]);
    const ex = new CodeExecutor({ workspace: "/tmp", execFileFn: mockExec });
    const result = await ex.execute("bad code", "python");
    expect(result.exitCode).toBe(1);
    expect(result.error).toBe("command failed");
    expect(result.stderr).toBe("error output");
  });

  it("handles ENOENT (command not found)", async () => {
    const errObj = Object.assign(new Error("not found"), { code: "ENOENT", errno: -2 });
    const mockExec = makeMockExecFile([
      (_f, _a, _o, cb) => cb(errObj as any, "", "")
    ]);
    const ex = new CodeExecutor({ workspace: "/tmp", execFileFn: mockExec });
    const result = await ex.execute("code", "python");
    expect(result.exitCode).toBe(-1);
    expect(result.error).toBe("python3 not found");
  });

  it("handles ETIMEDOUT", async () => {
    const errObj = Object.assign(new Error("timed out"), { code: "ETIMEDOUT" });
    const mockExec = makeMockExecFile([
      (_f, _a, _o, cb) => cb(errObj as any, "", "")
    ]);
    const ex = new CodeExecutor({ workspace: "/tmp", execFileFn: mockExec });
    const result = await ex.execute("code", "python");
    expect(result.killed).toBe(true);
  });

  it("truncates stdout exceeding outputLimitBytes", async () => {
    const big = "x".repeat(2048);
    const mockExec = makeMockExecFile([
      (_f, _a, _o, cb) => cb(null, big, "")
    ]);
    const ex = new CodeExecutor({ workspace: "/tmp", execFileFn: mockExec, outputLimitBytes: 100 });
    const result = await ex.execute("code", "python");
    expect(result.stdout).toHaveLength(100);
  });

  it("returns aborted result when signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const mockExec = vi.fn();
    const ex = new CodeExecutor({ workspace: "/tmp", execFileFn: mockExec });
    const result = await ex.execute("code", "python", controller.signal);
    expect(result.killed).toBe(true);
    expect(result.exitCode).toBe(-1);
    expect(result.error).toBe("Execution aborted.");
    expect(mockExec).not.toHaveBeenCalled();
  });

  it("aborts mid-execution when signal fires", async () => {
    const controller = new AbortController();
    const mockExec = makeMockExecFile([
      (f, a, o, cb) => {
        // simulate the signal firing before callback resolves
        controller.abort();
        cb(null, "output", "");
      }
    ]);
    const ex = new CodeExecutor({ workspace: "/tmp", execFileFn: mockExec });
    const result = await ex.execute("code", "python", controller.signal);
    expect(result.killed).toBe(true);
  });


  it("handles abort after process completes (settled check in onAbort)", async () => {
    const controller = new AbortController();
    const mockExec = makeMockExecFile([
      (_f, _a, _o, cb) => {
        // Process completes normally first
        cb(null, "output", "");
      }
    ]);
    const ex = new CodeExecutor({ workspace: "/tmp", execFileFn: mockExec });
    const result = await ex.execute("code", "python", controller.signal);
    expect(result.stdout).toBe("output");
    // Now abort - should not affect already settled result
    controller.abort();
  });

  it("aborts via onAbort then exec callback sees killed", async () => {
    const controller = new AbortController();
    let callbackInvoked = false;
    const mockExec = makeMockExecFile([
      (_f, _a, _o, cb) => {
        callbackInvoked = true;
        // Abort fires, then callback arrives
        controller.abort();
        cb(null, "output", "");
      }
    ]);
    const ex = new CodeExecutor({ workspace: "/tmp", execFileFn: mockExec });
    const result = await ex.execute("code", "python", controller.signal);
    expect(callbackInvoked).toBe(true);
    // The killed flag should be true since abort fired before callback settled
    expect(result.killed).toBe(true);
  });

  it("if(killed) block after exec callback resolves aborted result", async () => {
    const controller = new AbortController();
    let execCalled = false;
    const mockExec = makeMockExecFile([
      (_f, _a, _o, cb) => {
        execCalled = true;
        // Don't call cb immediately - abort fires first
        controller.abort();
        // Now call cb - but killed is already true, so settled will be set
        // and the if(killed) block should resolve
        setTimeout(() => cb(null, "late", ""), 0);
      }
    ]);
    const ex = new CodeExecutor({ workspace: "/tmp", execFileFn: mockExec });
    const result = await ex.execute("code", "python", controller.signal);
    expect(execCalled).toBe(true);
    // Either the aborted result or the late result, but killed should be true
    expect(result.killed).toBe(true);
  });

  it("onAbort returns early when already settled", async () => {
    const controller = new AbortController();
    let resolveCb = null as null | ((err: any, stdout: string, stderr: string) => void);
    const mockExec = vi.fn((_file: string, _args: readonly string[], _opts: Record<string, unknown>, cb: (err: any, stdout: string, stderr: string) => void) => {
      resolveCb = cb;
    });
    const ex = new CodeExecutor({ workspace: "/tmp", execFileFn: mockExec });
    const promise = ex.execute("code", "python", controller.signal);
    // Settle the process first (sets settled=true synchronously)
    resolveCb!(null, "done", "");
    // Now abort - onAbort should hit `if (settled) return;` and exit early
    controller.abort();
    // Wait a tick for any async cleanup
    await new Promise<void>((r) => setTimeout(r, 10));
    const result = await promise;
    expect(result.stdout).toBe("done");
    expect(result.killed).toBe(false);
  });

  it("onAbort fires then process completes but killed is true", async () => {
    const controller = new AbortController();
    const mockExec = makeMockExecFile([
      (_f, _a, _o, cb) => {
        controller.abort();
        // Process completes after abort
        cb(null, "done", "");
      }
    ]);
    const ex = new CodeExecutor({ workspace: "/tmp", execFileFn: mockExec });
    const result = await ex.execute("code", "python", controller.signal);
    // killed was set to true by onAbort before the callback settled
    expect(result.killed).toBe(true);
  });

  it("if(killed) block triggers when abort fires before callback", async () => {
    const controller = new AbortController();
    const mockExec = makeMockExecFile([
      (_f, _a, _o, cb) => {
        // Abort fires, setting killed=true
        controller.abort();
        // Delay callback so the if(killed) block runs first
        setTimeout(() => cb(null, "late", ""), 10);
      }
    ]);
    const ex = new CodeExecutor({ workspace: "/tmp", execFileFn: mockExec });
    const result = await ex.execute("code", "python", controller.signal);
    expect(result.killed).toBe(true);
  });

  it("shutdown is a no-op", () => {
    const ex = new CodeExecutor({ workspace: "/tmp" });
    expect(() => ex.shutdown()).not.toThrow();
  });

  it("executes real shell code (echo)", async () => {
    const ex = new CodeExecutor({ workspace: "/tmp" });
    const result = await ex.execute("echo realtest", "shell");
    expect(result.stdout.trim()).toBe("realtest");
    expect(result.exitCode).toBe(0);
  });
});
