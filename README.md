# Fractal Pi Extension

Pi package that exposes Fractal's Recursive Language Model (RLM) runtime as an LLM-callable Pi tool.

The extension registers the `fractal_rlm` tool, which delegates a self-contained task to a **native** RLM loop — no external `fractal` CLI required. The loop calls an OpenAI-compatible LLM, executes generated code in the workspace, and iterates until the model submits a final response.

## How It Works

1. **Tool registration** (`src/index.ts`): Registers `fractal_rlm` with Pi's extension API using a TypeBox parameter schema.
2. **Tool execution** (`src/tool.ts`): Resolves the workspace, invokes the RLM loop, and formats the result for Pi.
3. **RLM loop** (`src/rlm-loop.ts`): Iterates up to `maxIterations` times. Each iteration:
   - Builds a system + user prompt with workspace file listing, AGENTS.md instructions, and REPL history.
   - Calls the LLM via `LlmClient`.
   - Parses the model's JSON action (reasoning, code, language, optional SUBMIT).
   - Executes the code via `CodeExecutor` (Python or shell).
   - Appends the result to the iteration history.
4. **LLM client** (`src/llm-client.ts`): OpenAI-compatible chat completions client with retry, cost estimation, and abort support.
5. **Code executor** (`src/executor.ts`): Runs Python (`python3 -c`) or shell (`bash -c`) code in the workspace with timeout, output truncation, and abort handling.
6. **Prompt builder** (`src/prompt.ts`): Constructs system/user prompts from workspace state, AGENTS.md, file listings, and REPL history. Parses model responses into structured actions.
7. **Session management** (`src/session.ts`): Persists session history (turns, iterations, changed files) to `~/.local/state/fractal/workspaces/<key>/sessions/`.
8. **Formatting** (`src/format.ts`): Renders the final result (status, session, changed files, usage, diagnostics) with truncation and temp-file overflow.

## Install

```bash
pi install git:github.com/youngsemicolon/fractal-pi-extension
```

For local development:

```bash
pi -e ./src/index.ts
```

## Configuration

The RLM loop needs an OpenAI-compatible API key. Set one of:

```bash
export OPENROUTER_API_KEY=sk-or-...
# or
export OPENAI_API_KEY=sk-...
# or
export FRACTAL_LLM_API_KEY=sk-...
```

Optional environment variables:

- `OPENAI_BASE_URL` / `OPENROUTER_BASE_URL`: Override the API endpoint (default: `https://openrouter.ai/api/v1`).
- `FRACTAL_LM`: Default model id (default: `anthropic/claude-3.5-sonnet`).
- `FRACTAL_STATE_HOME`: Override the session state directory.

## Tool Parameters

- `task`: Required self-contained delegation prompt.
- `context`: Optional logs, diffs, or surrounding discussion.
- `workspace`: Optional workspace directory; defaults to Pi's current working directory.
- `include`: Optional additional directories accessible to the executor.
- `resume`: Optional existing Fractal session id to resume.
- `maxIterations`: Optional maximum RLM iterations (default: 30).
- `lm` / `subLm`: Optional LLM model overrides.
- `debug`, `fresh`, `ephemeral`: Optional runtime flags.

## Result Envelope

The tool returns a `FractalRun` with:

- `result`: `FractalHeadlessResult` — `session_id`, `workspace`, `status` (`succeeded` | `failed` | `max_iterations` | `interrupted`), `response`, `changed_files`, `usage`, `error`.
- `logs`: Diagnostic log lines from the RLM loop.
- `logsTruncated`: Whether logs were truncated at 100 KB.

## Development

```bash
npm install
npm run check
```

The test suite enforces 100% line, statement, function, and branch coverage.

### Source Files

| File | Description |
|---|---|
| `src/index.ts` | Pi extension entry point; registers `fractal_rlm` tool |
| `src/tool.ts` | Tool execution handler; resolves workspace and invokes RLM loop |
| `src/rlm-loop.ts` | Core RLM iteration loop with config building and fallback extraction |
| `src/llm-client.ts` | OpenAI-compatible LLM client with retry and cost estimation |
| `src/executor.ts` | Code executor for Python and shell with timeout/abort support |
| `src/prompt.ts` | Prompt builder, workspace file listing, and action parser |
| `src/session.ts` | Session persistence and history management |
| `src/format.ts` | Result formatting with truncation and temp-file overflow |
| `src/types.ts` | Shared TypeScript interfaces and constants |
