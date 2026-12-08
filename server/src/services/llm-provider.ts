type LlmRequest = { instructions: string; input: Array<Record<string, unknown>> };
type StreamEvent = { type: "delta"; delta: string } | { type: "reset" };
type StreamEventHandler = (event: StreamEvent) => Promise<void>;
type ProviderEvent = {
  type?: string;
  delta?: string;
  message?: string;
  status?: number;
  response?: { usage?: unknown; error?: { message?: string } };
  candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  usageMetadata?: unknown;
  error?: { message?: string; code?: number };
};

class ProviderError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

function providerOrder() {
  const providers: Array<"OpenAI" | "Gemini"> = [];
  if (process.env.OPENAI_API_KEY) providers.push("OpenAI");
  if (process.env.GEMINI_API_KEY) providers.push("Gemini");
  return providers;
}

function geminiContents(input: LlmRequest["input"]) {
  return input.map((item) => {
    const role = item.role === "assistant" || item.role === "model" ? "model" : "user";
    const content = item.content;
    const source = typeof content === "string" ? [{ type: "input_text", text: content }] : content;
    if (!Array.isArray(source)) throw new ProviderError("Invalid LLM input content.");
    const parts = source.map((part) => {
      if (!part || typeof part !== "object") throw new ProviderError("Invalid LLM content part.");
      const value = part as Record<string, unknown>;
      if (typeof value.text === "string") return { text: value.text };
      if (value.type === "input_image" && typeof value.image_url === "string") {
        const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(value.image_url);
        if (!match) throw new ProviderError("Only base64 image data is supported.");
        return { inline_data: { mime_type: match[1], data: match[2] } };
      }
      throw new ProviderError("Unsupported LLM content part.");
    });
    return { role, parts };
  });
}

function readDataEvents(buffer: string, onEvent: (data: string) => Promise<void>) {
  return async () => {
    let remaining = buffer;
    let boundary: RegExpExecArray | null;
    while ((boundary = /\r?\n\r?\n/.exec(remaining))) {
      const frame = remaining.slice(0, boundary.index);
      remaining = remaining.slice(boundary.index + boundary[0].length);
      const data = frame.split(/\r?\n/).filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim()).join("\n");
      if (data && data !== "[DONE]") await onEvent(data);
    }
    return remaining;
  };
}

async function consumeSse(response: Response, onEvent: (data: string) => Promise<void>) {
  if (!response.ok) {
    let message = `Provider request failed (${response.status}).`;
    try {
      const body = await response.json() as { error?: { message?: string } };
      message = body.error?.message || message;
    } catch { /* The provider may return a non-JSON error body. */ }
    throw new ProviderError(message, response.status);
  }
  if (!response.body) throw new ProviderError("Provider returned no response stream.");
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const consume = readDataEvents(buffer, onEvent);
    buffer = await consume();
  }
  buffer += decoder.decode();
  const consume = readDataEvents(`${buffer}\n\n`, onEvent);
  await consume();
}

async function streamOpenAi(request: LlmRequest, onEvent: StreamEventHandler) {
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: process.env.OPENAI_MODEL || "gpt-4.1-mini",
      instructions: request.instructions,
      input: request.input,
      max_output_tokens: 4096,
      stream: true,
      store: false,
    }),
    signal: AbortSignal.timeout(60000),
  });

  let responseText = "";
  let usage: unknown;
  await consumeSse(response, async (data) => {
    let event: ProviderEvent;
    try { event = JSON.parse(data); } catch { return; }
    if (event.type === "response.output_text.delta" && typeof event.delta === "string") {
      responseText += event.delta;
      await onEvent({ type: "delta", delta: event.delta });
    }
    if (event.type === "response.completed") usage = event.response?.usage;
    if (event.type === "error" || event.type === "response.failed") {
      throw new ProviderError(event.message || event.response?.error?.message || "OpenAI request failed.", event.status);
    }
  });
  if (!responseText.trim()) throw new ProviderError("OpenAI returned an empty response.");
  return { provider: "OpenAI", model: process.env.OPENAI_MODEL || "gpt-4.1-mini", usage };
}

async function streamGemini(request: LlmRequest, onEvent: StreamEventHandler) {
  const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": process.env.GEMINI_API_KEY || "",
    },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: request.instructions }] },
      contents: geminiContents(request.input),
      generationConfig: { maxOutputTokens: 4096 },
    }),
    signal: AbortSignal.timeout(60000),
  });

  let responseText = "";
  let usage: unknown;
  await consumeSse(response, async (data) => {
    let event: ProviderEvent;
    try { event = JSON.parse(data); } catch { return; }
    const delta = event.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("");
    if (delta) {
      responseText += delta;
      await onEvent({ type: "delta", delta });
    }
    if (event.usageMetadata) usage = event.usageMetadata;
    if (event.error) throw new ProviderError(event.error.message || "Gemini request failed.", event.error.code);
  });
  if (!responseText.trim()) throw new ProviderError("Gemini returned an empty response.");
  return { provider: "Gemini", model, usage };
}

export function configuredLlmProviders() {
  return providerOrder();
}

export async function streamLlm(request: LlmRequest, onEvent: StreamEventHandler) {
  let lastError: unknown;
  for (const provider of providerOrder()) {
    let emitted = false;
    try {
      const result = provider === "OpenAI"
        ? await streamOpenAi(request, async (event) => {
          if (event.type === "delta") emitted = true;
          await onEvent(event);
        })
        : await streamGemini(request, async (event) => {
          if (event.type === "delta") emitted = true;
          await onEvent(event);
        });
      return { ...result, usedFallback: provider !== providerOrder()[0] };
    } catch (error) {
      lastError = error;
      const status = error instanceof ProviderError ? error.status : undefined;
      const providers = providerOrder();
      const canFallback = provider !== providers[providers.length - 1]
        && (status === undefined || status === 429 || status >= 500);
      if (!canFallback) throw error;
      if (emitted) await onEvent({ type: "reset" });
    }
  }
  throw lastError || new ProviderError("No server-side LLM provider is configured.");
}
