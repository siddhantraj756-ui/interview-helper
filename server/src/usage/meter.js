'use strict';

const { randomUUID } = require('node:crypto');
const { query } = require('../db');

function environment() {
  return process.env.NODE_ENV === 'production' || process.env.RAILWAY_ENVIRONMENT_NAME === 'production'
    ? 'live' : 'test';
}

function rateCard(provider, model) {
  try {
    return JSON.parse(process.env.PROVIDER_RATES_INR || '{}')[provider + '/' + model];
  } catch { return null; }
}

const valid = n => Number.isFinite(n) && n >= 0;
const count = n => Number.isSafeInteger(n) && n >= 0;

// Prices are INR per million tokens or per hour of 16 kHz mono PCM16.
// Image tokens are already included in reported input. Snapshot cost at use.
function estimate(rate, provider, input, output, bytes) {
  if (provider === 'azure') return valid(rate?.hour) ? bytes / 32000 / 3600 * rate.hour : null;
  if (!count(input) || !count(output) || !valid(rate?.input) || !valid(rate?.output)) return null;
  return (input * rate.input + output * rate.output) / 1e6;
}

function meter({ userId, lease }, provider, model, image = false) {
  const id = randomUUID(), rate = rateCard(provider, model), env = environment();
  let bytes = 0, input = null, output = null, finished = false, timer;
  async function save(outcome) {
    const cost = estimate(rate, provider, input, output, bytes);
    try {
      await query(`INSERT INTO provider_usage AS u
        (id,user_id,session_id,environment,provider,model,images,outcome,input_tokens,output_tokens,audio_bytes,cost_inr)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
        ON CONFLICT (id) DO UPDATE SET outcome=EXCLUDED.outcome,input_tokens=EXCLUDED.input_tokens,
          output_tokens=EXCLUDED.output_tokens,audio_bytes=EXCLUDED.audio_bytes,cost_inr=EXCLUDED.cost_inr
        WHERE u.outcome='running' AND u.audio_bytes<=EXCLUDED.audio_bytes`,
      [id,userId,lease || null,env,provider,model,Number(image),outcome,input,output,bytes,cost]);
    } catch {
      // A telemetry outage must not interrupt answers or change wallet charging.
      console.warn('[meter] could not persist provider usage', provider, id);
    }
  }
  return {
    async start() {
      await save('running');
      if (provider === 'azure' && !finished) {
        timer = setInterval(() => void save('running'), 30000);
        timer.unref();
      }
    },
    audio(size) { if (!finished && count(size)) bytes += size; },
    usage(data) {
      if (!data) return;
      // Streaming updates are cumulative, never sum successive snapshots.
      const incoming = provider === 'openai' ? data.input_tokens : data.promptTokenCount;
      const outgoing = provider === 'openai' ? data.output_tokens :
        count(data.totalTokenCount) && count(incoming) ? data.totalTokenCount - incoming :
        count(data.candidatesTokenCount) ? data.candidatesTokenCount + (data.thoughtsTokenCount ?? 0) : null;
      if (count(incoming)) input = incoming;
      if (count(outgoing)) output = outgoing;
    },
    async finish(outcome) {
      if (finished) return;
      finished = true;
      clearInterval(timer);
      await save(outcome);
    },
  };
}

module.exports = { meter, environment, estimate };
