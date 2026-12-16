// India Post article numbers follow the UPU S10 format: two letters, an 8-digit serial, a check digit and "IN".
const ARTICLE_RE = /^[A-Z]{2}\d{9}IN$/;
// A range with or without the check digit and "IN": EK10000000-EK10000999 or EK100000003IN-EK100009995IN.
const SERIES_RE = /^([A-Z]{2})(\d{8})(?:\d(?:IN)?)?-([A-Z]{2})(\d{8})(?:\d(?:IN)?)?$/;

function checkDigit(serial) {
  const weights = [8, 6, 4, 2, 3, 5, 9, 7];
  const c = 11 - (weights.reduce((sum, w, i) => sum + w * Number(serial[i]), 0) % 11);
  return c === 10 ? 0 : c === 11 ? 5 : c;
}

const buildArticleNumber = (prefix, serial) => `${prefix}${serial}${checkDigit(serial)}IN`;

function validArticleNumber(value) {
  return ARTICLE_RE.test(value) && Number(value[10]) === checkDigit(value.slice(2, 10));
}

function parseSeries(text) {
  const m = SERIES_RE.exec(String(text ?? "").replace(/\s+/g, "").toUpperCase());
  if (!m || m[1] !== m[3] || Number(m[4]) < Number(m[2])) return null;
  return { prefix: m[1], start: Number(m[2]), end: Number(m[4]), key: `indiapost-${m[1]}${m[2]}` };
}

module.exports = { checkDigit, buildArticleNumber, validArticleNumber, parseSeries };
