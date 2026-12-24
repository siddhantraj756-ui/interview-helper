const sdk = require('microsoft-cognitiveservices-speech-sdk');

/** Interview speech is English-only; multilingual LID mangled technical terms. */
const DEFAULT_SPEECH_LANGUAGE = 'en-US';

function getAzureSpeechConfig() {
  const key = String(process.env.AZURE_SPEECH_KEY || '').trim();
  const region = String(process.env.AZURE_SPEECH_REGION || '').trim();
  if (!key || !region) {
    throw Object.assign(new Error('AZURE_SPEECH_KEY and AZURE_SPEECH_REGION must be set on the server'), {
      status: 503,
      code: 'SPEECH_NOT_CONFIGURED',
      expose: true,
    });
  }
  return { key, region };
}

function isAzureSpeechConfigured() {
  return !!(String(process.env.AZURE_SPEECH_KEY || '').trim() && String(process.env.AZURE_SPEECH_REGION || '').trim());
}

function getSegmentationSilenceTimeoutMs() {
  // Default Azure phrase end is often ~500ms, which splits one interview
  // question into two finals when the interviewer pauses briefly.
  const raw = Number(process.env.SPEECH_SEGMENTATION_SILENCE_MS || 2000);
  if (!Number.isFinite(raw) || raw < 500) return 2000;
  return Math.min(Math.floor(raw), 5000);
}

/**
 * Resolve a single Azure STT locale.
 * Multilingual / Hindi auto-detect is intentionally not used: it transliterates
 * English technical terms into Devanagari and hurts interview accuracy.
 */
function resolveSpeechLanguage(language) {
  const raw = String(language || DEFAULT_SPEECH_LANGUAGE).trim();
  if (!raw || /^auto$/i.test(raw) || /^multi$/i.test(raw)) {
    return DEFAULT_SPEECH_LANGUAGE;
  }
  // If a list was passed, keep the first English locale (or first entry).
  const parts = raw.split(/[,+|]/).map((part) => part.trim()).filter(Boolean);
  const english = parts.find((locale) => /^en(-|$)/i.test(locale));
  const chosen = english || parts[0] || DEFAULT_SPEECH_LANGUAGE;
  // Never run Hindi STT for interviews — it transliterates English tech terms.
  if (/^hi(-|$)/i.test(chosen)) return DEFAULT_SPEECH_LANGUAGE;
  return chosen;
}

function createAzureRecognizer({ onInterim, onFinal, onError, language = DEFAULT_SPEECH_LANGUAGE }) {
  const { key, region } = getAzureSpeechConfig();
  const locale = resolveSpeechLanguage(language);
  const speechConfig = sdk.SpeechConfig.fromSubscription(key, region);
  speechConfig.speechRecognitionLanguage = locale;
  speechConfig.setProperty(
    sdk.PropertyId.Speech_SegmentationSilenceTimeoutMs,
    String(getSegmentationSilenceTimeoutMs())
  );

  const pushStream = sdk.AudioInputStream.createPushStream(
    sdk.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1)
  );
  const audioConfig = sdk.AudioConfig.fromStreamInput(pushStream);
  const recognizer = new sdk.SpeechRecognizer(speechConfig, audioConfig);

  recognizer.recognizing = (_s, e) => {
    if (e.result.reason === sdk.ResultReason.RecognizingSpeech && e.result.text) {
      onInterim?.(e.result.text);
    }
  };

  recognizer.recognized = (_s, e) => {
    if (e.result.reason === sdk.ResultReason.RecognizedSpeech && e.result.text?.trim()) {
      onFinal?.(e.result.text.trim());
    }
  };

  recognizer.canceled = (_s, e) => {
    if (e.reason === sdk.CancellationReason.Error) {
      onError?.(e.errorDetails || 'Azure speech canceled');
    }
  };

  return {
    language: locale,
    languages: [locale],
    write(pcmBuffer) {
      // WebSocket frames can be views into a larger pooled Node buffer.
      const audio = ArrayBuffer.isView(pcmBuffer)
        ? pcmBuffer.buffer.slice(pcmBuffer.byteOffset, pcmBuffer.byteOffset + pcmBuffer.byteLength)
        : pcmBuffer;
      pushStream.write(audio);
    },
    async start() {
      await new Promise((resolve, reject) => {
        recognizer.startContinuousRecognitionAsync(resolve, reject);
      });
    },
    async stop() {
      await new Promise((resolve) => {
        recognizer.stopContinuousRecognitionAsync(() => {
          try { pushStream.close(); } catch (_) {}
          try { recognizer.close(); } catch (_) {}
          resolve();
        }, () => {
          try { pushStream.close(); } catch (_) {}
          try { recognizer.close(); } catch (_) {}
          resolve();
        });
      });
    },
  };
}

module.exports = {
  isAzureSpeechConfigured,
  createAzureRecognizer,
  getSegmentationSilenceTimeoutMs,
  resolveSpeechLanguage,
  DEFAULT_SPEECH_LANGUAGE,
};
