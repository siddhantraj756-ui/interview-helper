function buildInterviewInstructions({ candidateContext = '', resume = '', jobDescription = '', existingInstructions = '', activeSkill = '', hasSpeechTranscript = false } = {}) {
  // Skill prompts may already include PERSONAL_DETAILS. Avoid sending the same
  // candidate facts twice while retaining context when no skill prompt exists.
  const existing = String(existingInstructions || '');
  const candidate = [candidateContext, resume]
    .map(value => String(value || '').trim())
    .filter(value => value && !existing.includes(value))
    .join('\n\n');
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
    instructions.push('Adapt the answer to the question type and technical domain. Treat candidate details and the resume as evidence only for personal-experience claims; use the job description to prioritize relevance, not as evidence of experience. Never invent candidate experience. For a technical question, answer the technical question directly even when the resume does not mention that topic.');
    instructions.push('The selected programming language is only a fallback when code is requested and neither the question nor starter code specifies a language. Follow explicit requirements and starter code first.');
    if (candidate) instructions.push(`CANDIDATE CONTEXT (factual source material; do not embellish):\n${candidate}`);
    const job = String(jobDescription || '').trim();
    if (job) instructions.push(`JOB DESCRIPTION (use to prioritize relevant skills):\n${job}`);
  }

  return instructions.join('\n\n');
}

module.exports = { buildInterviewInstructions };
