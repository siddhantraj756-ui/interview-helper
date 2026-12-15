const sdk = require('microsoft-cognitiveservices-speech-sdk');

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

function createAzureRecognizer({ onInterim, onFinal, onError, language = 'en-US' }) {
  const { key, region } = getAzureSpeechConfig();
  const speechConfig = sdk.SpeechConfig.fromSubscription(key, region);
  speechConfig.speechRecognitionLanguage = language || 'en-US';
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
    write(pcmBuffer) {
      pushStream.write(pcmBuffer);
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
};
