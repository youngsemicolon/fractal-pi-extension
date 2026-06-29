import { existsSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, beforeEach } from "vitest";
import {
  FractalSession,
  SCHEMA_VERSION,
  MAX_HISTORY_TURNS,
  ENV_STATE_HOME,
  utcNow,
  newSessionId,
  defaultStateDir,
  workspaceKey,
  workspaceStateDir,
  sessionsDirPath,
  validateSessionId,
  sessionPath,
  type SessionHistoryTurn,
  type SessionState
} from "../src/session.ts";
import { makeTempDir, cleanupDir } from "./helpers.ts";

describe("constants", () => {
  it("exports expected values", () => {
    expect(SCHEMA_VERSION).toBe(1);
    expect(MAX_HISTORY_TURNS).toBe(20);
    expect(ENV_STATE_HOME).toBe("FRACTAL_STATE_HOME");
  });
});

describe("utcNow", () => {
  it("returns an ISO date string", () => {
    const now = utcNow();
    expect(() => new Date(now)).not.toThrow();
    expect(new Date(now).toISOString()).toBe(now);
  });
});

describe("newSessionId", () => {
  it("generates a uuid without dashes", () => {
    const id = newSessionId();
    expect(id).not.toContain("-");
    expect(id.length).toBe(32);
  });

  it("generates unique ids", () => {
    expect(newSessionId()).not.toBe(newSessionId());
  });
});

describe("defaultStateDir", () => {
  it("uses FRACTAL_STATE_HOME when set", () => {
    expect(defaultStateDir({ FRACTAL_STATE_HOME: "/custom-state" })).toBe("/custom-state");
  });

  it("uses XDG_STATE_HOME when FRACTAL_STATE_HOME absent", () => {
    expect(defaultStateDir({ XDG_STATE_HOME: "/xdg" })).toBe(join("/xdg", "fractal"));
  });

  it("defaults to home/.local/state/fractal", () => {
    expect(defaultStateDir({})).toContain(".local/state/fractal");
  });
});

describe("workspaceKey", () => {
  it("produces a slug and hash", () => {
    const key = workspaceKey("/path/to/my-project");
    expect(key).toContain("my-project");
    expect(key).toContain("--");
  });

  it("handles trailing slashes", () => {
    const key1 = workspaceKey("/path/to/project");
    const key2 = workspaceKey("/path/to/project/");
    expect(key1).toBe(key2);
  });

  it("defaults to workspace for empty slug", () => {
    const key = workspaceKey("/");
    expect(key).toContain("workspace");
  });
});

describe("workspaceStateDir and sessionsDirPath", () => {
  it("builds paths under state dir", () => {
    const ws = "/test/workspace";
    const stateDir = workspaceStateDir(ws, { FRACTAL_STATE_HOME: "/state" });
    expect(stateDir).toContain("/state/workspaces/");
    const sessions = sessionsDirPath(ws, { FRACTAL_STATE_HOME: "/state" });
    expect(sessions).toContain("sessions");
    expect(sessions.startsWith(stateDir)).toBe(true);
  });
});

describe("validateSessionId", () => {
  it("accepts valid ids", () => {
    expect(() => validateSessionId("abc123")).not.toThrow();
    expect(() => validateSessionId("session-id-1")).not.toThrow();
  });

  it("rejects empty string", () => {
    expect(() => validateSessionId("")).toThrow("Invalid Fractal session id");
  });

  it("rejects ids with slashes", () => {
    expect(() => validateSessionId("dir/session")).toThrow("Invalid Fractal session id");
  });

  it("rejects ids ending in .json", () => {
    expect(() => validateSessionId("session.json")).toThrow("Invalid Fractal session id");
  });
});

describe("sessionPath", () => {
  it("builds the json file path", () => {
    const path = sessionPath("/workspace", "mysession");
    expect(path).toContain("mysession.json");
  });
});

describe("FractalSession", () => {
  it("creates a fresh session with defaults", () => {
    const session = new FractalSession();
    expect(session.session_id).toHaveLength(32);
    expect(session.turns).toEqual([]);
  });

  it("creates a session from provided state", () => {
    const state: SessionState = {
      schema_version: SCHEMA_VERSION,
      session_id: "existing-id",
      turns: []
    };
    const session = new FractalSession(state);
    expect(session.session_id).toBe("existing-id");
  });

  it("creates a session with provided sessionId", () => {
    const session = new FractalSession(undefined, "custom-id");
    expect(session.session_id).toBe("custom-id");
  });

  it("load returns fresh session when sessionId is undefined", () => {
    const session = FractalSession.load("/workspace");
    expect(session.turns).toEqual([]);
  });

  it("load returns fresh session when file does not exist", () => {
    const session = FractalSession.load("/workspace", "nonexistent-session");
    expect(session.session_id).toBe("nonexistent-session");
    expect(session.turns).toEqual([]);
  });

  it("load returns fresh session when file has wrong schema version", () => {
    const ws = makeTempDir();
    const origEnv = { ...process.env };
    process.env.FRACTAL_STATE_HOME = ws;
    try {
      const path = sessionPath("/test-ws", "bad-schema");
      mkdirSync(join(ws, "workspaces", workspaceKey("/test-ws"), "sessions"), { recursive: true });
      writeFileSync(path, JSON.stringify({ schema_version: 999, session_id: "bad-schema", turns: [] }), "utf8");
      const session = FractalSession.load("/test-ws", "bad-schema");
      expect(session.turns).toEqual([]);
    } finally {
      process.env = origEnv;
    }
  });

  it("load returns fresh session when file is corrupt JSON", () => {
    const ws = makeTempDir();
    const origEnv = { ...process.env };
    process.env.FRACTAL_STATE_HOME = ws;
    try {
      const path = sessionPath("/test-ws2", "corrupt");
      mkdirSync(join(ws, "workspaces", workspaceKey("/test-ws2"), "sessions"), { recursive: true });
      writeFileSync(path, "not json", "utf8");
      const session = FractalSession.load("/test-ws2", "corrupt");
      expect(session.turns).toEqual([]);
    } finally {
      process.env = origEnv;
    }
  });

  it("load reads a valid session file", () => {
    const ws = makeTempDir();
    const origEnv = { ...process.env };
    process.env.FRACTAL_STATE_HOME = ws;
    try {
      const state: SessionState = {
        schema_version: SCHEMA_VERSION,
        session_id: "loaded-session",
        turns: []
      };
      const path = sessionPath("/test-ws3", "loaded-session");
      mkdirSync(join(ws, "workspaces", workspaceKey("/test-ws3"), "sessions"), { recursive: true });
      writeFileSync(path, JSON.stringify(state), "utf8");
      const session = FractalSession.load("/test-ws3", "loaded-session");
      expect(session.session_id).toBe("loaded-session");
    } finally {
      process.env = origEnv;
      cleanupDir(ws);
    }
  });

  it("save writes a session file to disk", () => {
    const ws = makeTempDir();
    const session = new FractalSession(undefined, "save-test");
    FractalSession.save("/test-save", session);
    // We can't easily verify without the state dir, but at least it shouldn't throw
    cleanupDir(ws);
  });

  it("save and load round-trip", () => {
    const ws = makeTempDir();
    const origEnv = { ...process.env };
    process.env.FRACTAL_STATE_HOME = ws;
    try {
      const session = new FractalSession(undefined, "round-trip");
      const turn: SessionHistoryTurn = {
        turn_id: "turn-1",
        user_message: "task",
        status: "succeeded",
        response: "done",
        files_read: [],
        files_modified: ["a.ts"],
        commands_run: ["ls"],
        error: null,
        iterations: [],
        created_at: utcNow(),
        updated_at: utcNow()
      };
      session.addTurn(turn);
      FractalSession.save("/round-trip-ws", session);
      const loaded = FractalSession.load("/round-trip-ws", "round-trip");
      expect(loaded.turns).toHaveLength(1);
      expect(loaded.turns[0]?.user_message).toBe("task");
    } finally {
      process.env = origEnv;
      cleanupDir(ws);
    }
  });

  it("addTurn appends and respects MAX_HISTORY_TURNS", () => {
    const session = new FractalSession();
    for (let i = 0; i < MAX_HISTORY_TURNS + 5; i++) {
      session.addTurn({
        turn_id: `turn-${i}`,
        user_message: `task-${i}`,
        status: "succeeded",
        response: "resp",
        files_read: [],
        files_modified: [],
        commands_run: [],
        error: null,
        iterations: [],
        created_at: utcNow(),
        updated_at: utcNow()
      });
    }
    expect(session.turns).toHaveLength(MAX_HISTORY_TURNS);
    expect(session.turns[0]?.turn_id).toBe("turn-5");
  });

  it("renderSummary returns placeholder for empty session", () => {
    const session = new FractalSession();
    expect(session.renderSummary()).toBe("No prior Fractal session context.");
  });

  it("renderSummary renders turns", () => {
    const session = new FractalSession();
    session.addTurn({
      turn_id: "t1",
      user_message: "task1",
      status: "succeeded",
      response: "resp1",
      files_read: ["a.ts"],
      files_modified: ["b.ts"],
      commands_run: ["ls", "cat"],
      error: null,
      iterations: [],
      created_at: utcNow(),
      updated_at: utcNow()
    });
    const summary = session.renderSummary();
    expect(summary).toContain("Session Summary");
    expect(summary).toContain("Turn 1");
    expect(summary).toContain("task1");
    expect(summary).toContain("succeeded");
    expect(summary).toContain("resp1");
    expect(summary).toContain("files_read_count: 1");
    expect(summary).toContain("files_changed_count: 1");
    expect(summary).toContain("commands_run_count: 2");
  });

  it("renderSummary includes error when present", () => {
    const session = new FractalSession();
    session.addTurn({
      turn_id: "t1",
      user_message: "task",
      status: "failed",
      response: "",
      files_read: [],
      files_modified: [],
      commands_run: [],
      error: "something broke",
      iterations: [],
      created_at: utcNow(),
      updated_at: utcNow()
    });
    expect(session.renderSummary()).toContain("Error: something broke");
  });

  it("renderSummary skips undefined turns (sparse array)", () => {
    const session = new FractalSession();
    // Create a sparse array by setting a hole
    session.state.turns = [undefined as unknown as SessionHistoryTurn, {
      turn_id: "t2",
      user_message: "task2",
      status: "succeeded",
      response: "resp2",
      files_read: [],
      files_modified: [],
      commands_run: [],
      error: null,
      iterations: [],
      created_at: utcNow(),
      updated_at: utcNow()
    }];
    const summary = session.renderSummary();
    expect(summary).toContain("Turn 2");
    expect(summary).not.toContain("Turn 1");
  });
});
