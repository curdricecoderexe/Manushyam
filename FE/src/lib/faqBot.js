// The FAQ assistant: finds the published FAQ that best answers a question. Nothing is generated — it
// only ever repeats answers the team wrote in Admin → Content → FAQs, or says it doesn't know.

const STOP = new Set("a an and any are as at be been by can could did do does for from get got had has have how i if in is it its me my of on or our please so tell than that the their them there this to up us was we what when where which who why will with would you your about after am just many much need want know hi hello hey".split(" "));
// Different words customers use for the same thing.
const SYNONYMS = {
  cod: "cash", keep: "leave", deliver: "delivery", delivered: "delivery", shipped: "shipping", ship: "shipping", shipment: "shipping", dispatch: "shipping", courier: "shipping",
  parcel: "order", package: "order", purchase: "order", money: "refund", refunded: "refund", exchange: "return", replace: "damaged", replacement: "damaged", broken: "damaged", leaking: "damaged", leaked: "damaged", defective: "damaged",
  bill: "invoice", gstin: "gst", upi: "payment", card: "payment", pay: "payment", netbanking: "payment", otp: "code", login: "sign", signin: "sign", charge: "free", cost: "price", debited: "deducted", sulphate: "sulfate", guest: "register", signup: "register", daily: "often", times: "often",
  dyed: "coloured", colored: "coloured", colour: "coloured", color: "coloured", work: "result", effect: "result", male: "men", female: "women", man: "men", woman: "women", status: "track", tracking: "track", abroad: "outside", international: "outside", overseas: "outside", foreign: "outside", dubai: "outside", usa: "outside", uk: "outside", promo: "coupon", voucher: "coupon", fee: "free", extra: "free", mobile: "phone", secure: "safe", pincode: "pin", opened: "open", bought: "buy", apply: "use", using: "use", ingredient: "ingredient", day: "long", bottle: "product", kit: "product", item: "product", oil: "product",
};
const SHORT = new Set(["men"]);

function stem(word) {
  let w = word;
  if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ies")) w = `${w.slice(0, -3)}y`;
  else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
  return w.length > 4 && w.endsWith("e") ? w.slice(0, -1) : w; // arrives / arrived → arriv
}
const BY_STEM = new Map(Object.entries(SYNONYMS).map(([word, same]) => [stem(word), same]));
const canonical = (word) => (SHORT.has(word) ? word : stem(BY_STEM.get(stem(word)) ?? word));

export function tokens(text) {
  const words = String(text).toLowerCase().normalize("NFC").replace(/[’']/g, "").replace(/\b(need|without|create|have to have|must have) (an? )?account\b/g, "register").match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter((w) => !STOP.has(w)).map(canonical))];
}

const ORDER_NUMBER = /\bMM\d{6}-[A-Z0-9]{5}\b/i;
const HUMAN = /\b(human|agent|person|someone|representative|executive|support (line|team|number)|customer care|helpline|call (me|you)|phone number|contact number|talk|speak)\b/i;
const WHERE_ORDER = /\b(where|track|tracking|status|locate)\b.*\b(order|parcel|package|shipment|delivery)\b|\b(order|parcel|package|shipment)\b.*\b(where|track|status|late|delayed|not (yet )?(arrived|received|come|delivered))\b/i;
const GREETING = /^\s*(hi+|hello|hey|namaste|good (morning|afternoon|evening)|vanakkam)[\s!.,]*$/i;
const THANKS = /^\s*(thanks?( you)?|thank you so much|ok(ay)?|great|got it)[\s!.,]*$/i;

const MIN_COVERAGE = 0.5;

// Scores every FAQ: rare words count for more, and words in the question for more than in the answer.
export function searchFaqs(question, faqs) {
  const asked = tokens(question);
  if (!asked.length || !faqs.length) return [];
  const docs = faqs.map((faq) => ({ faq, q: new Set(tokens(faq.question)), a: new Set(tokens(faq.answer)) }));
  const weight = (t) => {
    const n = docs.filter((d) => d.q.has(t) || d.a.has(t)).length;
    return Math.log(1 + docs.length / (n || 0.5));
  };
  const weights = new Map(asked.map((t) => [t, weight(t)]));
  const total = [...weights.values()].reduce((a, b) => a + b, 0);
  return docs
    .map(({ faq, q, a }) => {
      let score = 0;
      for (const [t, w] of weights) score += q.has(t) ? w : a.has(t) ? w * 0.6 : 0;
      const extra = [...q].filter((t) => !weights.has(t)).length;
      return { faq, score: score / total - extra * 0.01 };
    })
    .filter((r) => r.score >= MIN_COVERAGE * 0.6)
    .sort((x, y) => y.score - x.score);
}

// → { kind: "greeting" | "thanks" | "human" | "track" | "answer" | "unknown", faq?, related: [], orderNumber? }
export function answerQuestion(question, faqs) {
  const orderNumber = ORDER_NUMBER.exec(question)?.[0].toUpperCase();
  if (GREETING.test(question)) return { kind: "greeting", related: [] };
  if (THANKS.test(question)) return { kind: "thanks", related: [] };
  if (HUMAN.test(question) && !/\b(change|update|edit)\b/i.test(question)) return { kind: "human", related: [] };
  if (orderNumber || WHERE_ORDER.test(question)) return { kind: "track", orderNumber, related: [] };
  const hits = searchFaqs(question, faqs);
  if (hits[0]?.score >= MIN_COVERAGE) return { kind: "answer", faq: hits[0].faq, related: hits.slice(1, 3).map((h) => h.faq) };
  return { kind: "unknown", related: hits.slice(0, 3).map((h) => h.faq) };
}
