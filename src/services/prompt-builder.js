function buildInterviewInstructions({ candidateContext = '', resume = '', jobDescription = '', existingInstructions = '', activeSkill = '', hasSpeechTranscript = false } = {}) {
  // Skill prompts may already include PERSONAL_DETAILS / resume. Avoid sending the
  // same candidate facts twice while retaining context when no skill prompt exists.
  const existing = String(existingInstructions || '');
  const candidate = [candidateContext, resume]
    .map(value => String(value || '').trim())
    .filter(value => value && !existing.includes(value))
    .join('\n\n');
  const job = String(jobDescription || '').trim();
  const jobFresh = job && !existing.includes(job) ? job : '';
  const isInterview = ['interview', 'behavioral'].includes(String(activeSkill).toLowerCase());
  const instructions = [];

  // Skill prompts already define answer style and detail. Supply a baseline only
  // for skills without their own prompt, avoiding conflicting duplicate rules.
  if (!existing.trim()) {
    instructions.push(
      'You are a practical software engineer. Answer the question directly and accurately, and scale the detail to what was asked.',
      'For technical topics, explain the core idea and practical trade-offs. For coding questions, provide a working solution in the requested language.'
    );
  }

  if (hasSpeechTranscript) {
    instructions.push(`The latest user message labels its parts as TYPED INPUT and SPEECH TRANSCRIPTION. Treat the speech text as a speech-to-text transcript: use the sentence, active topic, and recent conversation to correct clear sound-alike transcription errors and answer the intended question. For example, in an object-oriented programming question, "polymer film" may mean "polymorphism"; in a programming question, "data affection" may mean "data abstraction". Apply a correction only when context strongly supports it; preserve plausible wording otherwise. If multiple interpretations remain plausible and materially change the answer, ask one brief clarification. Do not mention a correction when you can answer confidently.`);
  }

  if (isInterview) {
    instructions.push(
      'Adapt the answer to the question type and technical domain. Treat candidate details and the resume as evidence only for personal-experience claims; use the job description to prioritize relevance, not as evidence of experience. Never invent candidate experience. For a technical question, answer the technical question directly even when the resume does not mention that topic. For scenario, system-design, troubleshooting, and multi-part questions, deliver a complete spoken answer (approach, key steps/trade-offs, close) — not a truncated outline.'
    );
    instructions.push(
      'The selected programming language is only a fallback when code is requested and neither the question nor starter code specifies a language. Follow explicit requirements and starter code first.'
    );
    instructions.push(
      [
        'PERSONAL / SELF-INTRO QUESTIONS (tell me about yourself, introduce yourself, walk me through your background, etc.):',
        '- Answer in first person as the candidate, using only the resume/personal context below.',
        '- Deliver a ready-to-speak pitch (about 60–90 seconds worth of content), not a coaching framework.',
        '- Do not describe yourself as an AI, coach, or interview helper.',
        '- Do not ask for the resume again when candidate context is present.',
        '- Ignore any earlier assistant messages that spoke as an AI coach; stay in candidate voice for these questions.',
      ].join('\n')
    );
    if (!candidate && !String(candidateContext || resume || '').trim()) {
      instructions.push(
        'No resume/personal context is loaded. For self-intro questions, give a short adaptable outline only — never invent a biography or claim to be an AI assistant.'
      );
    }
  } else if (candidate || jobFresh) {
    // Default skill is DSA, but users still ask self-intro / experience questions.
    // Always attach profile context so answers can use the resume when relevant.
    instructions.push(
      'If the question is about the candidate\'s own background or experience, answer in first person using only the candidate context below — never as an AI coach. For pure DSA/coding questions, solve the problem normally and do not force resume details into the answer. Never invent candidate experience.'
    );
  }

  if (candidate) {
    instructions.push(`CANDIDATE CONTEXT (factual source material; do not embellish):\n${candidate}`);
  }
  if (jobFresh) {
    instructions.push(`JOB DESCRIPTION (use to prioritize relevant skills):\n${jobFresh}`);
  }

  return instructions.join('\n\n');
}

module.exports = { buildInterviewInstructions };
