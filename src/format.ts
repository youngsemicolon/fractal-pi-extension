import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, formatSize, truncateHead } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FractalHeadlessResult, FractalRun, FractalUsage } from "./types.ts";

export interface FormatOptions {
  maxBytes?: number;
  maxLines?: number;
  writeFullOutput?: (content: string) => string;
}

export function formatFractalRun(run: FractalRun, options: FormatOptions = {}): string {
  const fullText = renderRun(run);
  const truncation = truncateHead(fullText, {
    maxBytes: options.maxBytes ?? DEFAULT_MAX_BYTES,
    maxLines: options.maxLines ?? DEFAULT_MAX_LINES
  });
  if (!truncation.truncated) return truncation.content;

  const writeFullOutput = options.writeFullOutput ?? writeTempOutput;
  const outputPath = writeFullOutput(fullText);
  return `${truncation.content}\n\n[Output truncated: ${truncation.outputLines} of ${truncation.totalLines} lines (${formatSize(
    truncation.outputBytes
  )} of ${formatSize(truncation.totalBytes)}). Full output saved to: ${outputPath}]`;
}

export function renderRun(run: FractalRun): string {
  const { result } = run;
  const lines = [
    `Fractal status: ${formatStatus(result.status)}`,
    `Session: ${result.session_id || "(none)"}`,
    `Workspace: ${result.workspace || "(unknown)"}`,
    formatChangedFiles(result.changed_files),
    formatUsage(result.usage)
  ];
  if (result.error) lines.push(`Error: ${result.error}`);
  lines.push("", "Response:", result.response || "(empty response)");

  const diagnostics = formatDiagnostics(run, result);
  if (diagnostics) lines.push("", diagnostics);
  return lines.join("\n");
}

export function formatStatus(status: FractalHeadlessResult["status"]): string {
  if (status === "max_iterations") return "max iterations reached";
  return status;
}

export function formatChangedFiles(changedFiles: string[]): string {
  if (changedFiles.length === 0) return "Changed files: none";
  return ["Changed files:", ...changedFiles.map((file) => `- ${file}`)].join("\n");
}

export function formatUsage(usage: FractalUsage | null): string {
  if (usage === null) return "Usage: unavailable";
  return (
    `Usage: ${usage.iterations} iterations, ${usage.input_tokens} input tokens, ` +
    `${usage.output_tokens} output tokens, ${usage.context_tokens} context tokens, ` +
    `${usage.duration_ms} ms, $${usage.cost.toFixed(4)}`
  );
}

function formatDiagnostics(run: FractalRun, result: FractalHeadlessResult): string {
  const stderr = run.stderr.trim();
  if (result.status === "succeeded" || !stderr) return "";
  const suffix = run.stderrTruncated ? "\n[stderr truncated]" : "";
  return `Diagnostics:\n${stderr}${suffix}`;
}

function writeTempOutput(content: string): string {
  const path = join(tmpdir(), `fractal-pi-${randomUUID()}.txt`);
  writeFileSync(path, content, "utf8");
  return path;
}

