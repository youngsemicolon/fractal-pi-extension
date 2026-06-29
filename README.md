# Fractal Pi Extension

Pi package that exposes Fractal's Recursive Language Model runtime as an LLM-callable Pi tool.

The extension registers `fractal_rlm`, which delegates a self-contained task to Fractal headless mode:

```bash
fractal -p - --json --quiet --workspace <cwd>
```

Fractal owns provider/model configuration and sandbox execution. Pi gets back Fractal's stable JSON result envelope: status, session id, final response, changed files, usage, and error details.

## Install

Install and configure Fractal first:

```bash
uv tool install fractal-rlm
fractal config setup
```

Then install this Pi package:

```bash
pi install git:github.com/youngsemicolon/fractal-pi-extension
```

For local development:

```bash
pi -e ./src/index.ts
```

## Tool Parameters

- `task`: required self-contained delegation prompt.
- `context`: optional logs, diffs, or surrounding discussion.
- `workspace`: optional workspace directory; defaults to Pi's current working directory.
- `include`: optional additional directories, matching repeated Fractal `--include` flags.
- `resume`: optional Fractal session id.
- `maxIterations`: optional Fractal `--max-iterations`.
- `lm` / `subLm`: optional Fractal model overrides.
- `debug`, `fresh`, `ephemeral`: optional Fractal runtime flags.

Set `FRACTAL_PI_COMMAND` if `fractal` is not on PATH. Set `FRACTAL_PI_COMMAND_ARGS` to a JSON string array for wrapper commands, for example:

```bash
export FRACTAL_PI_COMMAND=uvx
export FRACTAL_PI_COMMAND_ARGS='["fractal-rlm"]'
```

## Development

```bash
npm install
npm run check
```

The test suite enforces 100% line, statement, function, and branch coverage.
