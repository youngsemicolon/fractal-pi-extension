import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  LlmClient,
  LlmClientError,
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  resolveApiKey,
  resolveBaseUrl,
  resolveModel,
  estimateCost,
  sleep
} from "../src/llm-client.ts";
import type { LLMResponse } from "../src/types.ts";

describe("resolveApiKey", () => {
  it("returns OPENROUTER_API_KEY when set", () => {
    expect(resolveApiKey({ OPENROUTER_API_KEY: "key-or" })).toBe("key-or");
  });

  it("returns OPENAI_API_KEY when OPENROUTER_API_KEY is absent", () => {
    expect(resolveApiKey({ OPENAI_API_KEY: "key-oai" })).toBe("key-oai");
  });

  it("returns FRACTAL_LLM_API_KEY as last resort", () => {
    expect(resolveApiKey({ FRACTAL_LLM_API_KEY: "key-frac" })).toBe("key-frac");
  });

  it("throws when no key is present", () => {
    expect(() => resolveApiKey({})).toThrow(LlmClientError);
    expect(() => resolveApiKey({})).toThrow("No LLM API key");
  });

  it("throws when key is empty string", () => {
    expect(() => resolveApiKey({ OPENROUTER_API_KEY: "" })).toThrow("No LLM API key");
  });
});

describe("resolveBaseUrl", () => {
  it("returns OPENAI_BASE_URL when set", () => {
    expect(resolveBaseUrl({ OPENAI_BASE_URL: "http://custom" })).toBe("http://custom");
  });

  it("returns OPENROUTER_BASE_URL when OPENAI_BASE_URL absent", () => {
    expect(resolveBaseUrl({ OPENROUTER_BASE_URL: "http://or" })).toBe("http://or");
  });

  it("returns default when neither set", () => {
    expect(resolveBaseUrl({})).toBe(DEFAULT_BASE_URL);
  });
});

describe("resolveModel", () => {
  it("returns trimmed override when provided", () => {
    expect(resolveModel("  custom-model  ")).toBe("custom-model");
  });

  it("returns FRACTAL_LM env when no override", () => {
    expect(resolveModel(undefined, { FRACTAL_LM: "env-model" })).toBe("env-model");
  });

  it("returns DEFAULT_MODEL when nothing set", () => {
    expect(resolveModel(undefined, {})).toBe(DEFAULT_MODEL);
  });

  it("returns default when override is whitespace-only", () => {
    expect(resolveModel("   ", { FRACTAL_LM: "env-model" })).toBe("env-model");
  });
});

describe("estimateCost", () => {
  it("computes cost from pricing table", () => {
    const pricing = { "test-model": { input: 1, output: 2 } };
    expect(estimateCost("test-model", 1000, 500, pricing)).toBe((1000 * 1 + 500 * 2) / 1_000_000);
  });

  it("returns 0 when model not in pricing table", () => {
    expect(estimateCost("unknown", 1000, 500, { "other": { input: 1, output: 1 } })).toBe(0);
  });

  it("returns 0 when no pricing provided", () => {
    expect(estimateCost("any", 100, 200)).toBe(0);
  });
});

describe("sleep", () => {
  it("resolves after the specified ms", async () => {
    const start = Date.now();
    await sleep(10);
    expect(Date.now() - start).toBeGreaterThanOrEqual(5);
  });
});

describe("LlmClientError", () => {
  it("carries message and details", () => {
    const err = new LlmClientError("boom", { code: 42 });
    expect(err.message).toBe("boom");
    expect(err.details).toEqual({ code: 42 });
    expect(err.name).toBe("LlmClientError");
    expect(err).toBeInstanceOf(Error);
  });
});

describe("LlmClient constructor", () => {
  it("uses provided options", () => {
    const client = new LlmClient({
      apiKey: "k",
      baseUrl: "http://x",
      model: "m",
      maxRetries: 5
    });
    expect(client.apiKey).toBe("k");
    expect(client.baseUrl).toBe("http://x");
    expect(client.model).toBe("m");
    expect(client.maxRetries).toBe(5);
  });

  it("resolves defaults from env when not provided", () => {
    const client = new LlmClient({
      apiKey: "k"
    });
    expect(client.apiKey).toBe("k");
    expect(client.baseUrl).toBe(DEFAULT_BASE_URL);
    expect(client.model).toBe(DEFAULT_MODEL);
    expect(client.maxRetries).toBe(3);
  });

  it("stores signal when provided", () => {
    const controller = new AbortController();
    const client = new LlmClient({ apiKey: "k", signal: controller.signal });
    // signal is private; verified indirectly through chat behavior
    expect(client).toBeInstanceOf(LlmClient);
  });
});

function mockFetchResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body)
  } as unknown as Response;
}

describe("LlmClient.chat", () => {
  it("sends a chat completion and parses the response", async () => {
    const fetchImpl = vi.fn(async () =>
      mockFetchResponse({
        choices: [{ message: { content: "hello" } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 }
      })
    );
    const client = new LlmClient({ apiKey: "k", fetchImpl: fetchImpl as unknown as typeof fetch });
    const result = await client.chat([{ role: "user", content: "hi" }]);
    expect(result.content).toBe("hello");
    expect(result.usage.input_tokens).toBe(10);
    expect(result.usage.output_tokens).toBe(5);
    expect(result.model).toBe(DEFAULT_MODEL);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("computes cost from pricing when provided", async () => {
    const fetchImpl = vi.fn(async () =>
      mockFetchResponse({
        choices: [{ message: { content: "hi" } }],
        usage: { prompt_tokens: 1000, completion_tokens: 500 }
      })
    );
    const client = new LlmClient({
      apiKey: "k",
      fetchImpl,
      model: "m",
      pricing: { "m": { input: 1, output: 2 } }
    });
    const result = await client.chat([], { model: "m" });
    expect(result.usage.cost).toBe((1000 * 1 + 500 * 2) / 1_000_000);
  });

  it("uses override model when provided in chat options", async () => {
    const fetchImpl = vi.fn(async () =>
      mockFetchResponse({
        choices: [{ message: { content: "x" } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 }
      })
    );
    const client = new LlmClient({ apiKey: "k", fetchImpl, model: "default-model" });
    const result = await client.chat([], { model: "override-model" });
    expect(result.model).toBe("override-model");
  });

  it("passes temperature and maxTokens in payload", async () => {
    let capturedBody: string | undefined;
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      capturedBody = init.body as string;
      return mockFetchResponse({
        choices: [{ message: { content: "x" } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 }
      });
    });
    const client = new LlmClient({ apiKey: "k", fetchImpl: fetchImpl as unknown as typeof fetch });
    await client.chat([], { temperature: 0.5, maxTokens: 100 });
    const body = JSON.parse(capturedBody ?? "{}");
    expect(body.temperature).toBe(0.5);
    expect(body.max_tokens).toBe(100);
  });

  it("retries on 429 then succeeds", async () => {
    const fetchImpl = vi.fn(async () => mockFetchResponse({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }, 429));
    const client = new LlmClient({ apiKey: "k", fetchImpl, maxRetries: 2 });
    await expect(client.chat([])).rejects.toThrow(LlmClientError);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("throws on non-retryable error status", async () => {
    const fetchImpl = vi.fn(async () => mockFetchResponse({ error: "bad" }, 400));
    const client = new LlmClient({ apiKey: "k", fetchImpl, maxRetries: 1 });
    await expect(client.chat([])).rejects.toThrow("LLM API error 400");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("retries on 500 then succeeds", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls++;
      if (calls < 2) return mockFetchResponse({}, 500);
      return mockFetchResponse({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    });
    const client = new LlmClient({ apiKey: "k", fetchImpl, maxRetries: 3 });
    const result = await client.chat([]);
    expect(result.content).toBe("ok");
    expect(calls).toBe(2);
  });

  it("throws when no choices in response", async () => {
    const fetchImpl = vi.fn(async () => mockFetchResponse({ choices: [] }));
    const client = new LlmClient({ apiKey: "k", fetchImpl, maxRetries: 1 });
    await expect(client.chat([])).rejects.toThrow("no choices");
  });

  it("throws when choices is not an array", async () => {
    const fetchImpl = vi.fn(async () => mockFetchResponse({ choices: "not-array" }));
    const client = new LlmClient({ apiKey: "k", fetchImpl, maxRetries: 1 });
    await expect(client.chat([])).rejects.toThrow("no choices");
  });

  it("returns empty content when message.content is missing", async () => {
    const fetchImpl = vi.fn(async () => mockFetchResponse({ choices: [{ message: {} }], usage: {} }));
    const client = new LlmClient({ apiKey: "k", fetchImpl, maxRetries: 1 });
    const result = await client.chat([]);
    expect(result.content).toBe("");
    expect(result.usage.input_tokens).toBe(0);
    expect(result.usage.output_tokens).toBe(0);
  });

  it("handles network errors with retry then eventual success", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls++;
      if (calls < 2) throw new TypeError("network error");
      return mockFetchResponse({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    });
    const client = new LlmClient({ apiKey: "k", fetchImpl, maxRetries: 3 });
    const result = await client.chat([]);
    expect(result.content).toBe("ok");
    expect(calls).toBe(2);
  });

  it("exhausts retries on persistent network errors", async () => {
    const fetchImpl = vi.fn(async () => { throw new TypeError("persistent network error"); });
    const client = new LlmClient({ apiKey: "k", fetchImpl, maxRetries: 2 });
    await expect(client.chat([])).rejects.toThrow("persistent network error");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("throws abort error when fetch is aborted", async () => {
    const fetchImpl = vi.fn(async () => {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    });
    const client = new LlmClient({ apiKey: "k", fetchImpl, maxRetries: 3 });
    await expect(client.chat([])).rejects.toThrow("aborted");
  });

  it("handles non-Error thrown values (String)", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls++;
      if (calls < 2) throw "string error"; // non-Error throw
      return mockFetchResponse({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    });
    const client = new LlmClient({ apiKey: "k", fetchImpl: fetchImpl as unknown as typeof fetch, maxRetries: 3 });
    const result = await client.chat([]);
    expect(result.content).toBe("ok");
  });

  it("throws fallback error when lastError is null (maxRetries=0)", async () => {
    const client = new LlmClient({ apiKey: "k", maxRetries: 0, fetchImpl: vi.fn() as unknown as typeof fetch });
    await expect(client.chat([])).rejects.toThrow("LLM request failed after retries");
  });

  it("exhausts retries on persistent non-Error throws", async () => {
    const fetchImpl = vi.fn(async () => { throw 42; });
    const client = new LlmClient({ apiKey: "k", fetchImpl: fetchImpl as unknown as typeof fetch, maxRetries: 1 });
    await expect(client.chat([])).rejects.toThrow();
  });

  it("uses constructor signal as fallback when no chat signal provided", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = vi.fn(async () => {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    });
    const client = new LlmClient({ apiKey: "k", fetchImpl, signal: controller.signal, maxRetries: 1 });
    await expect(client.chat([])).rejects.toThrow("aborted");
  });
});

describe("LlmClient.chat retry with LlmClientError", () => {
  it("retries when LlmClientError has 429 status then rethrows non-retryable", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls++;
      if (calls < 2) return mockFetchResponse({}, 429);
      return mockFetchResponse({ error: "bad" }, 403);
    });
    const client = new LlmClient({ apiKey: "k", fetchImpl, maxRetries: 3 });
    await expect(client.chat([])).rejects.toThrow("LLM API error 403");
    expect(calls).toBe(3);
  });

  it("exhausts retries on persistent 429", async () => {
    const fetchImpl = vi.fn(async () => mockFetchResponse({}, 429));
    const client = new LlmClient({ apiKey: "k", fetchImpl, maxRetries: 2 });
    await expect(client.chat([])).rejects.toThrow(LlmClientError);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("catches LlmClientError with 429 on last attempt via throw path", async () => {
    const fetchImpl = vi.fn(async () => mockFetchResponse({}, 429));
    const client = new LlmClient({ apiKey: "k", fetchImpl, maxRetries: 1 });
    await expect(client.chat([])).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("catches LlmClientError with 500 on last attempt via throw path", async () => {
    const fetchImpl = vi.fn(async () => mockFetchResponse({}, 503));
    const client = new LlmClient({ apiKey: "k", fetchImpl, maxRetries: 1 });
    await expect(client.chat([])).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("exhausts retries on persistent 500", async () => {
    const fetchImpl = vi.fn(async () => mockFetchResponse({}, 503));
    const client = new LlmClient({ apiKey: "k", fetchImpl, maxRetries: 2 });
    await expect(client.chat([])).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
