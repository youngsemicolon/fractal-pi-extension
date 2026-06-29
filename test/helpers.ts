import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function makeTempDir(prefix = "fractal-pi-test-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function writeFakeFractalScript(): string {
  const dir = makeTempDir("fractal-pi-script-");
  const script = join(dir, "fake-fractal.mjs");
  writeFileSync(
    script,
    `
const mode = process.argv[2];
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { stdin += chunk; });
process.stdin.on("end", () => {
  const payload = {
    session_id: "session-123",
    workspace: process.cwd(),
    status: "succeeded",
    response: "received:" + stdin,
    changed_files: ["src/example.ts"],
    usage: {
      input_tokens: 10,
      output_tokens: 5,
      cost: 0.0123,
      duration_ms: 42,
      iterations: 2,
      context_tokens: 9
    },
    error: null
  };
  if (mode === "failed") {
    payload.status = "failed";
    payload.response = "";
    payload.changed_files = [];
    payload.usage = null;
    payload.error = "model unavailable";
    process.stderr.write("diagnostic line");
    console.log(JSON.stringify(payload));
    process.exit(1);
  }
  if (mode === "stderr-big") {
    payload.status = "failed";
    payload.response = "";
    payload.changed_files = [];
    payload.usage = null;
    payload.error = "large stderr";
    process.stderr.write("e".repeat(2048));
    console.log(JSON.stringify(payload));
    process.exit(1);
  }
  if (mode === "success-nonzero") {
    console.log(JSON.stringify(payload));
    process.exit(1);
  }
  if (mode === "nonjson") {
    console.log("not json");
    process.exit(1);
  }
  if (mode === "big") {
    process.stdout.write("x".repeat(128));
    process.exit(0);
  }
  if (mode === "slow") {
    setTimeout(() => {
      console.log(JSON.stringify(payload));
    }, 1000);
    return;
  }
  console.log(JSON.stringify(payload));
});
`,
    "utf8"
  );
  return script;
}

export function fakeFractalEnv(script: string, mode = "ok"): NodeJS.ProcessEnv {
  return {
    ...process.env,
    FRACTAL_PI_COMMAND: process.execPath,
    FRACTAL_PI_COMMAND_ARGS: JSON.stringify([script, mode])
  };
}
