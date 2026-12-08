import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { Pool } from "pg";
import { configuredLlmProviders, streamLlm } from "../services/llm-provider";
import { hasActiveSubscription } from "../services/subscription";

type Variables = { userId: string };
const MAX_REQUEST_CHARS = 8 * 1024 * 1024;

export function createInferenceRoutes(pool: Pool) {
  const routes = new Hono<{ Variables: Variables }>();

  routes.post("/llm/stream", async (c) => {
    const contentLength = Number(c.req.header("Content-Length") || 0);
    if (contentLength > MAX_REQUEST_CHARS) return c.json({ error: "LLM_REQUEST_TOO_LARGE" }, 413);
    let body: Record<string, unknown>;
    try {
      const parsed = await c.req.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return c.json({ error: "INVALID_LLM_REQUEST" }, 400);
      body = parsed as Record<string, unknown>;
    } catch {
      return c.json({ error: "INVALID_LLM_REQUEST" }, 400);
    }

    if (JSON.stringify(body).length > MAX_REQUEST_CHARS ||
        typeof body.instructions !== "string" ||
        !Array.isArray(body.input) ||
        body.input.length < 1 ||
        body.input.length > 50 ||
        body.input.some((item) => !item || typeof item !== "object" ||
          !["user", "assistant", "model"].includes((item as Record<string, unknown>).role as string))) {
      return c.json({ error: "INVALID_LLM_REQUEST" }, 400);
    }

    const providers = configuredLlmProviders();
    if (!providers.length) return c.json({ error: "LLM_PROVIDER_UNAVAILABLE" }, 503);
    try {
      if (!await hasActiveSubscription(pool, c.get("userId"))) {
        return c.json({ error: "SUBSCRIPTION_REQUIRED" }, 402);
      }
    } catch {
      return c.json({ error: "SUBSCRIPTION_CHECK_FAILED" }, 500);
    }

    c.header("Cache-Control", "no-store");
    return streamSSE(c, async (stream) => {
      try {
        const result = await streamLlm(
          { instructions: body.instructions as string, input: body.input as Array<Record<string, unknown>> },
          async (event) => {
            if (event.type === "reset") {
              await stream.writeSSE({ event: "reset", data: "{}" });
            } else {
              await stream.writeSSE({ event: "delta", data: JSON.stringify({ delta: event.delta }) });
            }
          },
        );
        await stream.writeSSE({ event: "complete", data: JSON.stringify(result) });
      } catch (error) {
        console.error("LLM provider request failed", {
          name: error instanceof Error ? error.name : "UnknownError",
          status: typeof error === "object" && error !== null && "status" in error ? error.status : undefined,
        });
        await stream.writeSSE({ event: "error", data: JSON.stringify({ error: "LLM_REQUEST_FAILED" }) });
      }
    });
  });

  routes.post("/speech/token", async (c) => {
    try {
      if (!await hasActiveSubscription(pool, c.get("userId"))) {
        return c.json({ error: "SUBSCRIPTION_REQUIRED" }, 402);
      }
    } catch {
      return c.json({ error: "SUBSCRIPTION_CHECK_FAILED" }, 500);
    }

    const key = process.env.AZURE_SPEECH_KEY;
    const region = process.env.AZURE_SPEECH_REGION;
    if (!key || !region || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(region)) {
      return c.json({ error: "SPEECH_PROVIDER_UNAVAILABLE" }, 503);
    }

    try {
      const response = await fetch(`https://${region}.api.cognitive.microsoft.com/sts/v1.0/issueToken`, {
        method: "POST",
        headers: { "Ocp-Apim-Subscription-Key": key },
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) return c.json({ error: "SPEECH_PROVIDER_UNAVAILABLE" }, 503);
      const token = await response.text();
      if (!token.trim()) return c.json({ error: "SPEECH_PROVIDER_UNAVAILABLE" }, 503);
      return c.json({ token, region, expiresInSeconds: 600 }, 200, { "Cache-Control": "no-store" });
    } catch (error) {
      console.error("Azure Speech token exchange failed", {
        name: error instanceof Error ? error.name : "UnknownError",
      });
      return c.json({ error: "SPEECH_PROVIDER_UNAVAILABLE" }, 503);
    }
  });

  return routes;
}
