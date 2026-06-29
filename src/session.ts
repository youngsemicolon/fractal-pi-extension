import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { createHash, randomUUID } from "node:crypto";
import type { RLMIteration } from "./types.ts";

export const SCHEMA_VERSION = 1;
export const MAX_HISTORY_TURNS = 20;
export const ENV_STATE_HOME = "FRACTAL_STATE_HOME";

export interface SessionHistoryTurn {
  turn_id: string;
  user_message: string;
  status: string;
  response: string;
  files_read: string[];
  files_modified: string[];
  commands_run: string[];
  error: string | null;
  iterations: RLMIteration[];
  created_at: string;
  updated_at: string;
}

export interface SessionState {
  schema_version: number;
  session_id: string;
  turns: SessionHistoryTurn[];
}

export function utcNow(): string {
  return new Date().toISOString();
}

export function newSessionId(): string {
  return randomUUID().replace(/-/g, "");
}

export function defaultStateDir(env: NodeJS.ProcessEnv = process.env): string {
  const stateHome = env[ENV_STATE_HOME];
  if (stateHome) return stateHome;
  const xdgState = env.XDG_STATE_HOME;
  if (xdgState) return join(xdgState, "fractal");
  return join(homedir(), ".local", "state", "fractal");
}

export function workspaceKey(workspacePath: string): string {
  const resolved = workspacePath.replace(/\/+$/, "");
  const slugSource = resolved
    .split("/")
    .filter((p) => p.length > 0)
    .join("-");
  let slug = slugSource.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-._]+|[-._]+$/g, "");
  if (!slug) slug = "workspace";
  const digest = createHash("sha256").update(resolved).digest("hex").slice(0, 16);
  return `${slug.slice(0, 80)}--${digest}`;
}

export function workspaceStateDir(workspacePath: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(defaultStateDir(env), "workspaces", workspaceKey(workspacePath));
}

export function sessionsDirPath(workspacePath: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(workspaceStateDir(workspacePath, env), "sessions");
}

export function validateSessionId(sessionId: string): void {
  if (!sessionId || sessionId !== sessionId.split("/").pop() || sessionId.endsWith(".json")) {
    throw new Error(`Invalid Fractal session id: ${JSON.stringify(sessionId)}`);
  }
}

export function sessionPath(workspacePath: string, sessionId: string): string {
  validateSessionId(sessionId);
  return join(sessionsDirPath(workspacePath), `${sessionId}.json`);
}

export class FractalSession {
  state: SessionState;

  constructor(state?: SessionState, sessionId?: string) {
    this.state = state ?? {
      schema_version: SCHEMA_VERSION,
      session_id: sessionId ?? newSessionId(),
      turns: []
    };
  }

  get session_id(): string {
    return this.state.session_id;
  }

  get turns(): SessionHistoryTurn[] {
    return this.state.turns;
  }

  static load(workspacePath: string, sessionId?: string): FractalSession {
    if (sessionId === undefined) return new FractalSession();
    const path = sessionPath(workspacePath, sessionId);
    if (!existsSync(path)) return new FractalSession(undefined, sessionId);
    try {
      const data = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
      if (data && typeof data === "object" && data.schema_version === SCHEMA_VERSION) {
        return new FractalSession(data as unknown as SessionState, sessionId);
      }
    } catch {
      // fallthrough to fresh session
    }
    return new FractalSession(undefined, sessionId);
  }

  static save(workspacePath: string, session: FractalSession): void {
    const dir = sessionsDirPath(workspacePath);
    mkdirSync(dir, { recursive: true });
    const path = sessionPath(workspacePath, session.session_id);
    writeFileSync(path, JSON.stringify(session.state, null, 2), "utf8");
  }

  addTurn(turn: SessionHistoryTurn): void {
    this.state.turns.push(turn);
    if (this.state.turns.length > MAX_HISTORY_TURNS) {
      this.state.turns = this.state.turns.slice(-MAX_HISTORY_TURNS);
    }
  }

  renderSummary(): string {
    if (this.state.turns.length === 0) return "No prior Fractal session context.";
    const lines = ["## Session Summary"];
    for (let i = 0; i < this.state.turns.length; i++) {
      const turn = this.state.turns[i];
      if (!turn) continue;
      lines.push("");
      lines.push(`Turn ${i + 1} (${turn.turn_id})`);
      lines.push(`User: ${turn.user_message}`);
      lines.push(`Agent status: ${turn.status}`);
      if (turn.response) lines.push(`Agent response: ${turn.response}`);
      lines.push(`files_read_count: ${turn.files_read.length}`);
      lines.push(`files_changed_count: ${turn.files_modified.length}`);
      lines.push(`commands_run_count: ${turn.commands_run.length}`);
      if (turn.error) lines.push(`Error: ${turn.error}`);
    }
    return lines.join("\n");
  }
}
