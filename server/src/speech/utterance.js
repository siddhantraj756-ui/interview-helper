/**
 * Helpers for cloud-speech auto-respond: merge pause-split finals,
 * filter noise, and wrap transcripts for STT-aware LLM answers.
 */

const DEFAULT_GAP_MS = 1800;
const MIN_CHARS = 12;
const MIN_WORDS = 3;

const NOISE_ONLY = new Set([
  'ok', 'okay', 'yes', 'no', 'yeah', 'yep', 'nah', 'uh', 'um', 'hmm', 'huh',
  'ah', 'oh', 'right', 'sure', 'thanks', 'thank you', 'bye', 'hello', 'hi',
  'hey', 'outside', 'archer', 'dom', 'dom dom', 'pujo', 'water', 'like',
]);

function getUtteranceGapMs() {
  const raw = Number(process.env.SPEECH_UTTERANCE_GAP_MS || DEFAULT_GAP_MS);
  if (!Number.isFinite(raw) || raw < 400) return DEFAULT_GAP_MS;
  return Math.min(Math.floor(raw), 5000);
}

function normalizeTranscript(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function wordCount(text) {
  const cleaned = normalizeTranscript(text).replace(/[^\w\s'?]/g, ' ');
  return cleaned.split(/\s+/).filter(Boolean).length;
}

/**
 * Merge two consecutive finals from a mid-sentence pause.
 */
function mergeTranscripts(previous, next) {
  const a = normalizeTranscript(previous);
  const b = normalizeTranscript(next);
  if (!a) return b;
  if (!b) return a;
  if (a.toLowerCase().includes(b.toLowerCase())) return a;
  if (b.toLowerCase().includes(a.toLowerCase())) return b;

  const needsSpace = !/[\s([{/-]$/.test(a) && !/^[,.;:!?)]/.test(b);
  return needsSpace ? `${a} ${b}` : `${a}${b}`;
}

/**
 * Skip auto-LLM for silence leftovers, one-word noise, and non-questions.
 */
function shouldAutoAnswer(text) {
  const value = normalizeTranscript(text);
  if (!value) return false;

  const lower = value.toLowerCase().replace(/[.!,?]+$/g, '').trim();
  if (NOISE_ONLY.has(lower)) return false;

  const words = wordCount(value);
  const looksLikeQuestion = /[?]/.test(value)
    || /^(what|why|how|when|where|who|which|can|could|would|should|is|are|do|does|did|explain|describe|tell|walk|design|suppose|difference)\b/i.test(value);

  if (words < MIN_WORDS && value.length < MIN_CHARS && !looksLikeQuestion) {
    return false;
  }
  if (words === 1 && !looksLikeQuestion) {
    return false;
  }
  return true;
}

const SPEECH_CORRECTION_PROMPT = [
  'SPEECH INPUT: The user message is a live interview speech-to-text transcript.',
  'Correct clear sound-alike errors using the sentence, technical domain, and recent conversation before answering',
  '(e.g. "Azores" → "Azure", "Water dependencies in spring group" → "What are dependencies in Spring Boot",',
  '"Designer ETL pipeline" → "Design an ETL pipeline", "polymer film" → "polymorphism" when OOP context fits).',
  'Apply a correction only when context strongly supports it; otherwise keep the wording.',
  'If the transcript is clearly incomplete and no coherent question can be inferred, ask one brief clarification.',
  'Otherwise answer the intended interview question fully and directly — especially for scenario, design, and multi-step technical questions.',
  'Do not stop after a short outline when a complete spoken answer is expected.',
  'Do not mention transcription corrections when you can answer confidently.',
  'Do not narrate that you fixed the transcript.',
].join(' ');

function wrapSpeechTranscriptForLlm(text) {
  const value = normalizeTranscript(text);
  return `SPEECH TRANSCRIPTION:\n${value}`;
}

function buildSpeechAwarePrompt(basePrompt = '') {
  const base = String(basePrompt || '').trim();
  if (!base) return SPEECH_CORRECTION_PROMPT;
  if (base.includes('SPEECH INPUT:')) return base;
  return `${base}\n\n${SPEECH_CORRECTION_PROMPT}`;
}

module.exports = {
  getUtteranceGapMs,
  normalizeTranscript,
  mergeTranscripts,
  shouldAutoAnswer,
  wrapSpeechTranscriptForLlm,
  buildSpeechAwarePrompt,
  SPEECH_CORRECTION_PROMPT,
};
