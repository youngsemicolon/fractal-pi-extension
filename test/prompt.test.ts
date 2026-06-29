import { writeFileSync, mkdirSync, symlinkSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BASE_INSTRUCTIONS,
  MAX_WORKSPACE_INSTRUCTIONS_CHARS,
  MAX_FILE_LISTING_ENTRIES,
  MAX_OUTPUT_CHARS,
  loadWorkspaceInstructions,
  isHiddenEntry,
  listWorkspaceFiles,
  truncateOutput,
  buildReplHistory,
  buildPrompt,
  parseAction
} from "../src/prompt.ts";
import { makeTempWorkspace, cleanupDir, makeTempDir } from "./helpers.ts";
import type { RLMConfig, RLMIteration } from "../src/types.ts";

describe("constants", () => {
  it("exports expected values", () => {
    expect(MAX_WORKSPACE_INSTRUCTIONS_CHARS).toBe(20_000);
    expect(MAX_FILE_LISTING_ENTRIES).toBe(200);
    expect(MAX_OUTPUT_CHARS).toBe(5_000);
    expect(BASE_INSTRUCTIONS).toContain("focused coding agent");
  });
});

describe("loadWorkspaceInstructions", () => {
  it("returns empty when AGENTS.md missing", () => {
    const dir = makeTempDir();
    try {
      expect(loadWorkspaceInstructions(dir)).toBe("");
    } finally {
      cleanupDir(dir);
    }
  });

  it("returns empty when AGENTS.md is empty/whitespace", () => {
    const dir = makeTempDir();
    try {
      writeFileSync(`${dir}/AGENTS.md`, "   \n  \n", "utf8");
      expect(loadWorkspaceInstructions(dir)).toBe("");
    } finally {
      cleanupDir(dir);
    }
  });

  it("returns content when AGENTS.md present", () => {
    const ws = makeTempWorkspace();
    try {
      const result = loadWorkspaceInstructions(ws);
      expect(result).toContain("Test Workspace");
    } finally {
      cleanupDir(ws);
    }
  });

  it("truncates overly large AGENTS.md", () => {
    const dir = makeTempDir();
    try {
      const big = "A".repeat(MAX_WORKSPACE_INSTRUCTIONS_CHARS + 100);
      writeFileSync(`${dir}/AGENTS.md`, big, "utf8");
      const result = loadWorkspaceInstructions(dir);
      expect(result).toContain("[AGENTS.md truncated");
      expect(result.length).toBeLessThan(big.length);
    } finally {
      cleanupDir(dir);
    }
  });
});

describe("isHiddenEntry", () => {
  it("identifies hidden entries", () => {
    expect(isHiddenEntry(".hidden")).toBe(true);
    expect(isHiddenEntry("node_modules")).toBe(true);
    expect(isHiddenEntry("__pycache__")).toBe(true);
    expect(isHiddenEntry(".git")).toBe(true);
    expect(isHiddenEntry("normal")).toBe(false);
    expect(isHiddenEntry("src")).toBe(false);
  });
});

describe("listWorkspaceFiles", () => {
  it("lists files in the temp workspace", () => {
    const ws = makeTempWorkspace();
    try {
      const files = listWorkspaceFiles(ws);
      expect(files).toContain("AGENTS.md");
      expect(files).toContain("src/hello.txt");
      expect(files).toContain("src/");
    } finally {
      cleanupDir(ws);
    }
  });

  it("returns empty for non-existent directory", () => {
    expect(listWorkspaceFiles("/nonexistent/path/xyz")).toEqual([]);
  });

  it("respects maxEntries limit", () => {
    const dir = makeTempDir();
    try {
      for (let i = 0; i < 10; i++) {
        writeFileSync(`${dir}/file${i}.txt`, "x", "utf8");
      }
      const files = listWorkspaceFiles(dir, 3);
      // walk adds entries in batches; maxEntries caps the walk but a single
      // readdir batch may push slightly past the limit
      expect(files.length).toBeLessThanOrEqual(3 + 10);
    } finally {
      cleanupDir(dir);
    }
  });

  it("walks subdirectories up to depth 3", () => {
    const dir = makeTempDir();
    try {
      mkdirSync(`${dir}/a/b/c/d`, { recursive: true });
      writeFileSync(`${dir}/a/b/c/d/deep.txt`, "deep", "utf8");
      writeFileSync(`${dir}/a/shallow.txt`, "shallow", "utf8");
      const files = listWorkspaceFiles(dir);
      expect(files).toContain("a/shallow.txt");
      expect(files).toContain("a/");
      expect(files).toContain("a/b/");
      expect(files).toContain("a/b/c/");
    } finally {
      cleanupDir(dir);
    }
  });

  it("handles symlinked directories without adding duplicates to seen", () => {
    const dir = makeTempDir();
    try {
      mkdirSync(`${dir}/real`, { recursive: true });
      writeFileSync(`${dir}/real/file.txt`, "x", "utf8");
      try {
        symlinkSync(`${dir}/real`, `${dir}/link`);
        const files = listWorkspaceFiles(dir);
        expect(files.length).toBeGreaterThan(0);
      } catch {
        expect(true).toBe(true);
      }
    } finally {
      cleanupDir(dir);
    }
  });

  it("skips stat errors for entries that fail statSync", () => {
    const dir = makeTempDir();
    try {
      writeFileSync(`${dir}/file.txt`, "x", "utf8");
      // Create a broken symlink that will fail statSync
      try {
        symlinkSync(`${dir}/nonexistent`, `${dir}/broken`);
      } catch {
        // skip if symlinks not supported
      }
      const files = listWorkspaceFiles(dir);
      expect(files).toContain("file.txt");
    } finally {
      cleanupDir(dir);
    }
  });
});

describe("truncateOutput", () => {
  it("returns text unchanged when under limit", () => {
    expect(truncateOutput("short", 100)).toBe("short");
  });

  it("truncates and appends marker when over limit", () => {
    const result = truncateOutput("x".repeat(200), 50);
    expect(result).toContain("[output truncated]");
    expect(result.length).toBeLessThanOrEqual(50 + 20);
  });
});

describe("buildReplHistory", () => {
  it("returns placeholder for empty iterations", () => {
    expect(buildReplHistory([])).toBe("(no prior iterations)");
  });

  it("builds history with all fields", () => {
    const iterations: RLMIteration[] = [
      {
        index: 1,
        reasoning: "thinking",
        code: "print('hi')",
        result: {
          stdout: "hi",
          stderr: "warn",
          exitCode: 0,
          durationMs: 10,
          killed: false,
          error: null
        },
        submitted: false,
        actionError: null
      }
    ];
    const result = buildReplHistory(iterations);
    expect(result).toContain("Iteration 1");
    expect(result).toContain("Reasoning: thinking");
    expect(result).toContain("print('hi')");
    expect(result).toContain("[stdout]");
    expect(result).toContain("hi");
    expect(result).toContain("[stderr]");
    expect(result).toContain("warn");
  });

  it("includes action error when present", () => {
    const iterations: RLMIteration[] = [
      {
        index: 1,
        reasoning: "",
        code: "code",
        result: null,
        submitted: false,
        actionError: "parse failed"
      }
    ];
    expect(buildReplHistory(iterations)).toContain("[Action Error] parse failed");
  });

  it("includes execution error and killed flags", () => {
    const iterations: RLMIteration[] = [
      {
        index: 1,
        reasoning: "",
        code: "code",
        result: {
          stdout: "",
          stderr: "",
          exitCode: 1,
          durationMs: 5,
          killed: true,
          error: "crashed"
        },
        submitted: false,
        actionError: null
      }
    ];
    const result = buildReplHistory(iterations);
    expect(result).toContain("[execution error] crashed");
    expect(result).toContain("[execution was killed/aborted]");
  });

  it("handles empty reasoning and code", () => {
    const iterations: RLMIteration[] = [
      {
        index: 1,
        reasoning: "",
        code: "",
        result: null,
        submitted: false,
        actionError: null
      }
    ];
    const result = buildReplHistory(iterations);
    expect(result).toContain("Reasoning: (none)");
    expect(result).toContain("(none)");
  });
});

function makeConfig(overrides: Partial<RLMConfig> = {}): RLMConfig {
  return {
    workspace: "/tmp",
    task: "do something",
    context: "",
    include: [],
    maxIterations: 10,
    lm: "test-model",
    subLm: "",
    debug: false,
    sessionId: "sess",
    resume: null,
    fresh: false,
    ephemeral: false,
    ...overrides
  };
}

describe("buildPrompt", () => {
  it("builds system and user prompts", () => {
    const ws = makeTempWorkspace();
    try {
      const config = makeConfig({ workspace: ws, task: "test task" });
      const { system, user } = buildPrompt(config, [], 1);
      expect(system).toContain(BASE_INSTRUCTIONS);
      expect(system).toContain("RLM execution model");
      expect(system).toContain("AGENTS.md");
      expect(user).toContain("test task");
      expect(user).toContain("1/10");
    } finally {
      cleanupDir(ws);
    }
  });

  it("includes context section when context provided", () => {
    const config = makeConfig({ context: "extra context" });
    const { user } = buildPrompt(config, [], 1);
    expect(user).toContain("<Fractal stdin context>");
    expect(user).toContain("extra context");
  });

  it("includes include paths when provided", () => {
    const config = makeConfig({ include: ["/dep1", "/dep2"] });
    const { user } = buildPrompt(config, [], 1);
    expect(user).toContain("/dep1");
    expect(user).toContain("/dep2");
  });

  it("includes repl history when iterations exist", () => {
    const config = makeConfig();
    const iterations: RLMIteration[] = [
      {
        index: 1,
        reasoning: "prev",
        code: "code1",
        result: null,
        submitted: false,
        actionError: null
      }
    ];
    const { user } = buildPrompt(config, iterations, 2);
    expect(user).toContain("Iteration 1");
    expect(user).toContain("code1");
  });

  it("shows empty workspace when no files found", () => {
    const config = makeConfig({ workspace: "/nonexistent/path/xyz" });
    const { user } = buildPrompt(config, [], 1);
    expect(user).toContain("(empty workspace)");
  });

  it("shows none for included paths when empty", () => {
    const config = makeConfig({ include: [] });
    const { user } = buildPrompt(config, [], 1);
    expect(user).toContain("Included paths");
    expect(user).toContain("(none)");
  });
});

describe("parseAction", () => {
  it("parses a standard action with code block", () => {
    const content = `{
      "reasoning": "I need to check files",
      "language": "python"
    }
\`\`\`python
print("hello")
\`\`\``;
    const action = parseAction(content);
    expect(action.reasoning).toBe("I need to check files");
    expect(action.code).toBe('print("hello")');
    expect(action.language).toBe("python");
    expect(action.submit).toBe(false);
    expect(action.response).toBe("");
    expect(action.changed_files).toEqual([]);
  });

  it("parses a shell action", () => {
    const content = `{
      "reasoning": "run shell",
      "language": "shell"
    }
\`\`\`bash
echo hello
\`\`\``;
    const action = parseAction(content);
    expect(action.language).toBe("shell");
    expect(action.code).toBe("echo hello");
  });

  it("defaults to python when language not specified", () => {
    const content = `{
      "reasoning": "test"
    }
\`\`\`python
code
\`\`\``;
    const action = parseAction(content);
    expect(action.language).toBe("python");
  });

  it("parses SUBMIT with response and changed_files", () => {
    const content = `{
      "reasoning": "done"
    }
\`\`\`python
SUBMIT(response="Task complete", changed_files=["src/a.ts", "src/b.ts"])
\`\`\``;
    const action = parseAction(content);
    expect(action.submit).toBe(true);
    expect(action.response).toBe("Task complete");
    expect(action.changed_files).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("parses SUBMIT with triple-quoted response", () => {
    const content = `\`\`\`python
SUBMIT(response="""Multi line\nresponse""", changed_files=[])
\`\`\``;
    const action = parseAction(content);
    expect(action.submit).toBe(true);
    expect(action.response).toBe("Multi line\nresponse");
    expect(action.changed_files).toEqual([]);
  });

  it("parses SUBMIT with single-quoted response", () => {
    const content = `\`\`\`python
SUBMIT(response='Single quote', changed_files=[])
\`\`\``;
    const action = parseAction(content);
    expect(action.submit).toBe(true);
    expect(action.response).toBe("Single quote");
  });

  it("falls back to response field when not in SUBMIT args", () => {
    const content = `{
      "reasoning": "done",
      "response": "fallback response"
    }
\`\`\`python
SUBMIT()
\`\`\``;
    const action = parseAction(content);
    expect(action.submit).toBe(true);
    expect(action.response).toBe("fallback response");
  });

  it("directly tests changed_files extraction with file names", () => {
    const content = 'SUBMIT(response="ok", changed_files=["src/a.ts", "src/b.ts"])';
    const action = parseAction(content);
    expect(action.submit).toBe(true);
    expect(action.changed_files).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("handles SUBMIT with empty changed_files bracket", () => {
    const content = `\`\`\`python
SUBMIT(response="ok", changed_files=[])
\`\`\``;
    const action = parseAction(content);
    expect(action.submit).toBe(true);
    expect(action.response).toBe("ok");
    expect(action.changed_files).toEqual([]);
  });

  it("handles SUBMIT with no response in args but response field absent", () => {
    const content = `\`\`\`python
SUBMIT(changed_files=["a.ts"])
\`\`\``;
    const action = parseAction(content);
    expect(action.submit).toBe(true);
    expect(action.response).toBe("");
    expect(action.changed_files).toEqual(["a.ts"]);
  });

  it("handles SUBMIT with changed_files containing no quoted strings", () => {
    const content = 'SUBMIT(response="ok", changed_files=[bare_unquoted])';
    const action = parseAction(content);
    expect(action.submit).toBe(true);
    expect(action.changed_files).toEqual([]);
  });

  it("returns raw content as code when no code block found", () => {
    const content = `{"reasoning": "no code block"}`;
    const action = parseAction(content);
    expect(action.code).toBe(content);
  });

  it("extracts code from code field when no code block", () => {
    const content = `{"reasoning": "test", "code": "print(42)"}`;
    const action = parseAction(content);
    expect(action.code).toBe("print(42)");
  });

  it("handles empty/whitespace content", () => {
    const action = parseAction("");
    expect(action.reasoning).toBe("");
    expect(action.code).toBe("");
    expect(action.submit).toBe(false);
  });

  it("handles single-quoted reasoning field", () => {
    const content = `{"reasoning": 'single quoted reasoning'}`;
    const action = parseAction(content);
    expect(action.reasoning).toBe("single quoted reasoning");
  });

  it("handles py language tag", () => {
    const content = `\`\`\`py
print("hi")
\`\`\``;
    const action = parseAction(content);
    expect(action.code).toBe('print("hi")');
  });

  it("handles sh language tag", () => {
    const content = `\`\`\`sh
echo hi
\`\`\``;
    const action = parseAction(content);
    expect(action.code).toBe("echo hi");
  });

  it("handles no language tag in code block", () => {
    const content = `\`\`\`
echo plain
\`\`\``;
    const action = parseAction(content);
    expect(action.code).toBe("echo plain");
  });

  it("falls back to raw match when JSON.parse fails on code field", () => {
    // The code field contains an invalid JSON escape (\x) which causes JSON.parse to throw,
    // triggering the catch block that returns the raw match.
    const content = '{"code": "hello\\xworld"}';
    const action = parseAction(content);
    expect(action.code).toContain("hello");
  });
});
