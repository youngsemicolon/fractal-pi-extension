import type { LLMMessage, LLMResponse } from "./types.ts";

export class LlmClientError extends Error {
  constructor(
    message: string,
    readonly details: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = "LlmClientError";
  }
}

export interface LlmClientOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  signal?: AbortSignal;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  pricing?: Record<string, { input: number; output: number }>;
}

export const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";
export const DEFAULT_MODEL = "anthropic/claude-3.5-sonnet";

export function resolveApiKey(env: NodeJS.ProcessEnv = process.env): string {
  const key =
    env.OPENROUTER_API_KEY ?? env.OPENAI_API_KEY ?? env.FRACTAL_LLM_API_KEY ?? "";
  if (!key) {
    throw new LlmClientError(
      "No LLM API key found. Set OPENROUTER_API_KEY (or OPENAI_API_KEY)."
    );
  }
  return key;
}

export function resolveBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return env.OPENAI_BASE_URL ?? env.OPENROUTER_BASE_URL ?? DEFAULT_BASE_URL;
}

export function resolveModel(
  override: string | undefined,
  env: NodeJS.ProcessEnv = process.env
): string {
  return override?.trim() || env.FRACTAL_LM || DEFAULT_MODEL;
}

export function estimateCost(
  model: string,
  inputTokens: number,
  outputTokens: number,
  pricing?: Record<string, { input: number; output: number }>
): number {
  if (pricing && pricing[model]) {
    const p = pricing[model];
    return (inputTokens * p.input + outputTokens * p.output) / 1_000_000;
  }
  return 0;
}

export interface ChatCompletionPayload {
  model: string;
  messages: LLMMessage[];
  temperature?: number;
  max_tokens?: number;
}

export class LlmClient {
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;
  private readonly pricing: Record<string, { input: number; output: number }> | undefined;
  private readonly signal?: AbortSignal;

  constructor(options: LlmClientOptions = {}) {
    this.apiKey = options.apiKey ?? resolveApiKey();
    this.baseUrl = options.baseUrl ?? resolveBaseUrl();
    this.model = options.model ?? DEFAULT_MODEL;
    this.maxRetries = options.maxRetries ?? 3;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.pricing = options.pricing;
    if (options.signal !== undefined) this.signal = options.signal;
  }

  async chat(
    messages: LLMMessage[],
    options: {
      model?: string;
      signal?: AbortSignal;
      temperature?: number;
      maxTokens?: number;
    } = {}
  ): Promise<LLMResponse> {
    const model = options.model ?? this.model;
    const payload: ChatCompletionPayload = { model, messages };
    if (options.temperature !== undefined) payload.temperature = options.temperature;
    if (options.maxTokens !== undefined) payload.max_tokens = options.maxTokens;

    const signal = options.signal ?? this.signal;
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < this.maxRetries; attempt++) {
      try {
        const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this.apiKey}`,
            "HTTP-Referer": "https://github.com/youngsemicolon/fractal-pi-extension",
            "X-Title": "fractal-pi-extension"
          },
          body: JSON.stringify(payload),
          ...(signal !== undefined ? { signal } : {})
        });
        if (response.status === 429 || response.status >= 500) {
          lastError = new LlmClientError(`LLM API returned ${response.status}`, {
            status: response.status,
            attempt
          });
          if (attempt < this.maxRetries - 1) {
            await sleep(Math.pow(2, attempt) * 500);
            continue;
          }
        }
        if (!response.ok) {
          const text = await response.text();
          throw new LlmClientError(`LLM API error ${response.status}: ${text}`, {
            status: response.status
          });
        }
        return await this.parseResponse(response, model);
      } catch (error) {
        if (error instanceof LlmClientError && (error.details.status === 429 || (typeof error.details.status === "number" && (error.details.status as number) >= 500))) {
          lastError = error;
          continue;
        }
        if (error instanceof Error && error.name === "AbortError") {
          throw new LlmClientError("LLM request aborted.");
        }
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt < this.maxRetries - 1) {
          await sleep(Math.pow(2, attempt) * 500);
          continue;
        }
      }
    }
    throw lastError ?? new LlmClientError("LLM request failed after retries.");
  }

  private async parseResponse(response: Response, model: string): Promise<LLMResponse> {
    const data: Record<string, unknown> = await response.json();
    const choices = data.choices;
    if (!Array.isArray(choices) || choices.length === 0) {
      throw new LlmClientError("LLM response contained no choices.", { data });
    }
    const first = choices[0] as Record<string, unknown>;
    const message = first.message as Record<string, unknown> | undefined;
    const content = typeof message?.content === "string" ? message.content : "";
    const usageRaw = data.usage as Record<string, unknown> | undefined;
    const inputTokens = typeof usageRaw?.prompt_tokens === "number" ? usageRaw.prompt_tokens : 0;
    const outputTokens =
      typeof usageRaw?.completion_tokens === "number" ? usageRaw.completion_tokens : 0;
    const cost = estimateCost(model, inputTokens, outputTokens, this.pricing);
    return { content, usage: { input_tokens: inputTokens, output_tokens: outputTokens, cost }, model };
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
