function parseEmailList(value) {
  return String(value || '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function getFreeAccessEmails() {
  return parseEmailList(process.env.FREE_ACCESS_EMAILS);
}

function hasFreeAccess(email) {
  if (!email) return false;
  return getFreeAccessEmails().includes(String(email).trim().toLowerCase());
}

function getPlanConfig() {
  return {
    code: process.env.PLAN_CODE || 'pro',
    name: process.env.PLAN_NAME || 'OpenCluely Pro',
    currency: process.env.PLAN_CURRENCY || 'INR',
    pricePaise: Number(process.env.PLAN_PRICE_PAISE || 49900),
    intervalDays: Number(process.env.PLAN_INTERVAL_DAYS || 30),
  };
}

module.exports = {
  getFreeAccessEmails,
  hasFreeAccess,
  getPlanConfig,
};
