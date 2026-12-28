function getPlatformOpenAiKey() {
  return String(process.env.OPENAI_API_KEY || '').trim();
}

function getPlatformGeminiKey() {
  return String(
    process.env.GEMINI_PAID_API_KEY
      || process.env.GEMINI_API_KEY
      || process.env.GEMINI_FREE_API_KEY
      || ''
  ).trim();
}

function isPlatformAiConfigured() {
  return !!(getPlatformOpenAiKey() || getPlatformGeminiKey());
}

function getPreferredPlatformProvider() {
  if (getPlatformOpenAiKey()) return 'openai';
  if (getPlatformGeminiKey()) return 'gemini';
  return null;
}

async function streamOpenAiText({ prompt, history = [], text, imageBase64 = null, mimeType = 'image/png', signal, onDelta, model, meter }) {
  const apiKey = getPlatformOpenAiKey();
  if (!apiKey) throw Object.assign(new Error('OPENAI_API_KEY is not configured on the server'), { status: 503, code: 'PROVIDER_UNAVAILABLE', expose: true });

  const input = (history || [])
    .filter((turn) => turn?.content)
    .map((turn) => ({
      role: turn.role === 'model' || turn.role === 'assistant' ? 'assistant' : 'user',
      content: turn.content,
    }));
  const imageData = String(imageBase64 || '').trim();
  if (imageData) {
    const dataUrl = imageData.startsWith('data:')
      ? imageData
      : `data:${mimeType || 'image/png'};base64,${imageData}`;
    input.push({
      role: 'user',
      content: [
        {
          type: 'input_text',
          text: text || 'An image is attached below. Read the interview/technical question from the image and answer it directly. Do not ask the user to re-upload or type the question.',
        },
        {
          type: 'input_image',
          image_url: dataUrl,
          detail: 'auto',
        },
      ],
    });
  } else {
    input.push({ role: 'user', content: text });
  }

  require('../usage/limits').counts.openai++;
  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      instructions: prompt || '',
      input,
      max_output_tokens: Number(process.env.AI_MAX_OUTPUT_TOKENS || 8192),
      stream: true,
      store: false,
    }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(Number(process.env.AI_TIMEOUT_MS || 90000))]) : AbortSignal.timeout(Number(process.env.AI_TIMEOUT_MS || 90000)),
  });

  if (!response.ok) {
    let body = {};
    try { body = await response.json(); } catch (_) {}
    throw Object.assign(new Error(body?.error?.message || `OpenAI HTTP ${response.status}`), {
      status: response.status,
      code: 'PROVIDER_ERROR',
      expose: true,
    });
  }

  let answer = '';
  let buffer = '';
  const consume = (eventText) => {
    const data = eventText
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .join('\n');
    if (!data || data === '[DONE]') return;
    let event;
    try { event = JSON.parse(data); } catch (_) { return; }
    meter.usage(event.response?.usage);
    if (event.type === 'response.failed' || event.type === 'error') throw Error('OpenAI stream failed');
    if (event.type === 'response.output_text.delta' && event.delta) {
      answer += event.delta;
      onDelta?.(event.delta);
    }
  };

  for await (const chunk of response.body) {
    buffer += Buffer.from(chunk).toString('utf8');
    let boundary;
    while ((boundary = /\r?\n\r?\n/.exec(buffer)) !== null) {
      consume(buffer.slice(0, boundary.index));
      buffer = buffer.slice(boundary.index + boundary[0].length);
    }
  }
  if (buffer.trim()) consume(buffer);
  if (!answer.trim()) throw Object.assign(new Error('OpenAI returned an empty response'), { status: 502, code: 'PROVIDER_ERROR', expose: true });

  return {
    response: answer.trim(),
    metadata: { provider: 'OpenAI', model, mode: 'managed' },
  };
}

async function streamGeminiText({ prompt, history = [], text, imageBase64 = null, mimeType = 'image/png', signal, onDelta, model, meter }) {
  const apiKey = getPlatformGeminiKey();
  if (!apiKey) throw Object.assign(new Error('GEMINI_API_KEY is not configured on the server'), { status: 503, code: 'PROVIDER_UNAVAILABLE', expose: true });

  const contents = [];
  for (const turn of history || []) {
    if (!turn?.content) continue;
    contents.push({
      role: turn.role === 'assistant' || turn.role === 'model' ? 'model' : 'user',
      parts: [{ text: turn.content }],
    });
  }
  const imageData = String(imageBase64 || '').trim().replace(/^data:[^;]+;base64,/, '');
  const userParts = [{
    text: imageData
      ? (text || 'An image is attached below. Read the interview/technical question from the image and answer it directly. Do not ask the user to re-upload or type the question.')
      : text,
  }];
  if (imageData) {
    userParts.push({
      inlineData: {
        mimeType: mimeType || 'image/png',
        data: imageData,
      },
    });
  }
  contents.push({ role: 'user', parts: userParts });

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;
  require('../usage/limits').counts.gemini++;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: prompt ? { parts: [{ text: prompt }] } : undefined,
      contents,
      generationConfig: { maxOutputTokens: Number(process.env.AI_MAX_OUTPUT_TOKENS || 8192) },
    }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(Number(process.env.AI_TIMEOUT_MS || 90000))]) : AbortSignal.timeout(Number(process.env.AI_TIMEOUT_MS || 90000)),
  });

  if (!response.ok) {
    let body = {};
    try { body = await response.json(); } catch (_) {}
    throw Object.assign(new Error(body?.error?.message || `Gemini HTTP ${response.status}`), {
      status: response.status,
      code: 'PROVIDER_ERROR',
      expose: true,
    });
  }

  let answer = '';
  let buffer = '';
  const consume = (eventText) => {
    const data = eventText
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .join('\n');
    if (!data || data === '[DONE]') return;
    let event;
    try { event = JSON.parse(data); } catch (_) { return; }
    meter.usage(event.usageMetadata);
    if (event.error) throw Error('Gemini stream failed');
    const pieces = event?.candidates?.[0]?.content?.parts || [];
    for (const part of pieces) {
      if (part.text) {
        answer += part.text;
        onDelta?.(part.text);
      }
    }
  };

  for await (const chunk of response.body) {
    buffer += Buffer.from(chunk).toString('utf8');
    let boundary;
    while ((boundary = /\r?\n\r?\n/.exec(buffer)) !== null) {
      consume(buffer.slice(0, boundary.index));
      buffer = buffer.slice(boundary.index + boundary[0].length);
    }
  }
  if (buffer.trim()) consume(buffer);
  if (!answer.trim()) throw Object.assign(new Error('Gemini returned an empty response'), { status: 502, code: 'PROVIDER_ERROR', expose: true });

  return {
    response: answer.trim(),
    metadata: { provider: 'Gemini', model, mode: 'managed' },
  };
}

async function generateManagedText(payload, onDelta) {
  const preferred = getPreferredPlatformProvider();
  if (!preferred) {
    throw Object.assign(new Error('No platform AI key configured. Set OPENAI_API_KEY or GEMINI_API_KEY on the server.'), {
      status: 503,
      code: 'PROVIDER_UNAVAILABLE',
      expose: true,
    });
  }

  async function attempt(provider) {
    const openai = provider === 'openai';
    const model = openai ? process.env.OPENAI_MODEL || 'gpt-4.1-mini' : process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
    const meter = require('../usage/meter').meter(payload.account, provider, model, !!payload.imageBase64);
    void meter.start();
    try {
      const stream = openai ? streamOpenAiText : streamGeminiText;
      const result = await stream({ ...payload, model, meter, onDelta });
      await meter.finish('completed');
      return result;
    } catch (error) {
      await meter.finish(payload.signal?.aborted ? 'cancelled' : 'failed');
      throw error;
    }
  }
  if (preferred === 'openai') {
    try {
      return await attempt('openai');
    } catch (err) {
      console.warn('[managed-ai] OpenAI attempt failed');
      if (payload.signal?.aborted) throw err;
      if (getPlatformGeminiKey()) return attempt('gemini');
      throw err;
    }
  }
  return attempt('gemini');
}

module.exports = {
  isPlatformAiConfigured,
  getPreferredPlatformProvider,
  generateManagedText,
};
