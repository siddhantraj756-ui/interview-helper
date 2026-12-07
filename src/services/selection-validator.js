const CODING_LANGUAGES = Object.freeze(['cpp', 'c', 'python', 'java', 'javascript', 'typescript']);
const ACTIVE_SKILLS = Object.freeze(['dsa', 'interview']);
const SETTING_SELECT_OPTIONS = Object.freeze({
  speechProvider: ['azure', 'whisper'],
  whisperDevice: ['auto', 'cpu', 'cuda'],
  whisperCaptureMode: ['vad', 'manual'],
  whisperResponseTarget: ['both', 'chat', 'overlay']
});

function normalizeCodingLanguage(value) {
  const language = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return CODING_LANGUAGES.includes(language) ? language : null;
}

function normalizeActiveSkill(value) {
  const skill = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return ACTIVE_SKILLS.includes(skill) ? skill : null;
}

function isValidSettingSelection(name, value) {
  if (name === 'codingLanguage') return Boolean(normalizeCodingLanguage(value));
  if (name === 'activeSkill') return Boolean(normalizeActiveSkill(value));
  const options = SETTING_SELECT_OPTIONS[name];
  return !options || (typeof value === 'string' && options.includes(value.trim().toLowerCase()));
}

module.exports = { CODING_LANGUAGES, ACTIVE_SKILLS, SETTING_SELECT_OPTIONS, normalizeCodingLanguage, normalizeActiveSkill, isValidSettingSelection };
