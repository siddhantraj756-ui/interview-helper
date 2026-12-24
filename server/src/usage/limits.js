'use strict';

// Per server process. Monthly successful answers still use usage_counters.
const buckets = new Map();
const counts = { requests: 0, openai: 0, gemini: 0, azure: 0 };
function acquire(userId, now = Date.now()) {
  let entry = buckets.get(userId);
  if (!entry) {
    entry = { starts: [], running: 0 };
    buckets.set(userId, entry);
  }
  entry.starts = entry.starts.filter(at => now - at < 60000);
  if (entry.running >= 3 || entry.starts.length >= 30) {
    throw Object.assign(Error('Managed request limit reached. Please retry shortly.'),
      { code: 'RATE_LIMITED', status: 429, expose: true });
  }
  entry.running++;
  entry.starts.push(now);
  counts.requests++;
  let done = false;
  return () => { if (!done) entry.running--; done = true; };
}
setInterval(() => {
  for (const [id, entry] of buckets) {
    if (!entry.running && Date.now() - entry.starts.at(-1) >= 60000) buckets.delete(id);
  }
}, 60000).unref();
module.exports = { acquire, counts };
