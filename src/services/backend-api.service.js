const DEFAULT_API_BASE_URL = "https://br-red-hill-beklg55k-opencluelyapi.compute.c-9.us-east-2.aws.neon.tech";
const BACKEND_ERROR_MESSAGES = {
  AUTH_REQUIRED: "Sign in to your OpenCluely account first.",
  AUTH_SESSION_UNAVAILABLE: "Could not refresh the account session. Sign in again and retry.",
  ACCOUNT_UNAVAILABLE: "This account is currently unavailable. Contact support.",
  SUBSCRIPTION_REQUIRED: "An active subscription is required for cloud AI and Azure Speech.",
  SUBSCRIPTION_CHECK_FAILED: "Could not verify the subscription. Please retry shortly.",
  SPEECH_PROVIDER_UNAVAILABLE: "Server-managed Azure Speech is temporarily unavailable.",
  LLM_PROVIDER_UNAVAILABLE: "Server-side AI is not configured or is temporarily unavailable.",
  LLM_REQUEST_FAILED: "The server-side AI request failed. Please retry."
};

class BackendApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'BackendApiError';
    this.status = status;
    this.code = code;
  }
}

class BackendApiService {
  constructor({ baseUrl, fetchImpl = global.fetch } = {}) {
    this.baseUrl = String(baseUrl || process.env.OPENCLUELY_API_BASE_URL || DEFAULT_API_BASE_URL).replace(/\/+$/, "");
    this.fetch = fetchImpl;
    this.getAccessToken = null;
  }

  setAccessTokenProvider(provider) {
    this.getAccessToken = provider;
  }

  isConfigured() {
    return !!this.baseUrl;
  }

  async _get(path) {
    const response = await this.fetch(`${this.baseUrl}${path}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(6000),
    });
    const body = await response.json();
    return { ok: response.ok, status: response.status, body };
  }

  async _authorized(path, options = {}) {
    let token;
    try {
      token = await this.getAccessToken?.();
    } catch (error) {
      throw new BackendApiError(`Could not refresh the account session: ${error.message}`, 401, 'AUTH_SESSION_UNAVAILABLE');
    }
    if (!token) throw new BackendApiError('Sign in to your OpenCluely account first.', 401, 'AUTH_REQUIRED');
    const response = await this.fetch(`${this.baseUrl}${path}`, {
      ...options,
      headers: {
        accept: "application/json",
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...options.headers,
        Authorization: `Bearer ${token}`,
      },
      signal: options.signal || AbortSignal.timeout(60000),
    });
    if (!response.ok) {
      let payload = {};
      try {
        const body = await response.json();
        if (body && typeof body === 'object') payload = body;
      } catch { /* The API may return a non-JSON error. */ }
      const code = payload.error;
      throw new BackendApiError(
        payload.message || BACKEND_ERROR_MESSAGES[code] || code || `Backend request failed (${response.status}).`,
        response.status,
        code
      );
    }
    return response;
  }

  async getHealth() {
    try {
      const [live, ready] = await Promise.all([
        this._get("/health/live"),
        this._get("/health/ready"),
      ]);
      return {
        configured: true,
        healthy: live.ok && ready.ok && ready.body.database === "ok",
        service: live.body.service || "OpenCluely API",
        database: ready.body.database || "unavailable",
      };
    } catch {
      return {
        configured: true,
        healthy: false,
        service: "OpenCluely API",
        database: "unavailable",
        error: "BACKEND_UNAVAILABLE",
      };
    }
  }

  async getAccountStatus() {
    const response = await this._authorized("/v1/me/entitlements", { signal: AbortSignal.timeout(10000) });
    const payload = await response.json();
    return {
      subscription: payload.subscription || null,
      entitlements: payload.entitlements || [],
      hasActiveSubscription: !!payload.subscription,
    };
  }

  async getSpeechToken() {
    const response = await this._authorized("/v1/speech/token", {
      method: "POST",
      body: "{}",
      signal: AbortSignal.timeout(15000),
    });
    return response.json();
  }

  async streamLlm(request, { onDelta, onReset, onRequestStart, onFirstToken } = {}) {
    const startedAt = performance.now();
    let firstTokenTimeMs = null;
    const response = await this._authorized("/v1/llm/stream", {
      method: "POST",
      body: JSON.stringify(request),
      headers: { accept: "text/event-stream" },
    });
    onRequestStart?.("Neon API");
    if (!response.body) throw new BackendApiError("Backend returned no response stream.", 502, "EMPTY_STREAM");

    let buffer = "";
    const decoder = new TextDecoder();
    let result = null;
    let answer = "";
    const consumeFrame = (frame) => {
      const lines = frame.split(/\r?\n/);
      const eventName = lines.find(line => line.startsWith("event:"))?.slice(6).trim();
      const data = lines.filter(line => line.startsWith("data:")).map(line => line.slice(5).trim()).join("\n");
      if (!data) return;
      const payload = JSON.parse(data);
      if (eventName === "delta" && typeof payload.delta === "string") {
        if (firstTokenTimeMs === null) {
          firstTokenTimeMs = performance.now() - startedAt;
          onFirstToken?.("Neon API");
        }
        answer += payload.delta;
        onDelta?.(payload.delta);
      } else if (eventName === "reset") {
        answer = "";
        onReset?.();
      } else if (eventName === "complete") {
        result = payload;
      } else if (eventName === "error") {
        const code = payload.error;
        throw new BackendApiError(BACKEND_ERROR_MESSAGES[code] || code || "LLM request failed.", 502, code);
      }
    };

    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        consumeFrame(buffer.slice(0, boundary.index));
        buffer = buffer.slice(boundary.index + boundary[0].length);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) consumeFrame(buffer);
    if (!result || !answer.trim()) throw new BackendApiError("Backend stream ended before a complete response.", 502, "INCOMPLETE_STREAM");
    return {
      response: answer.trim(),
      metadata: {
        ...result,
        streamed: true,
        timeToFirstTokenMs: firstTokenTimeMs,
        processingTime: performance.now() - startedAt,
      },
    };
  }
}

module.exports = new BackendApiService();
module.exports.BackendApiError = BackendApiError;
module.exports.BackendApiService = BackendApiService;
