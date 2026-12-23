const { PincodeRule, getDeliverySettings } = require("../Models/Delivery");
const { shiprocketConfigured, checkServiceability } = require("./shiprocket");
const { indiaPostEnabled, COURIER: INDIA_POST } = require("./indiaPost");
const { getEnv } = require("../Config/runtime");
const { logger } = require("../Utils/logger");

const PIN_RE = /^[1-9][0-9]{5}$/;
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// Minutes since midnight and weekday, in India time.
function istClock(now) {
  const d = new Date(now.getTime() + 5.5 * 3600 * 1000);
  return { minutes: d.getUTCHours() * 60 + d.getUTCMinutes(), day: d.getUTCDay() };
}
const toMinutes = (hhmm) => {
  const [h, m] = String(hhmm).split(":").map(Number);
  return h * 60 + m;
};
function clockLabel(hhmm) {
  const [h, m] = String(hhmm).split(":").map(Number);
  const suffix = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 || 12;
  return m ? `${h12}:${String(m).padStart(2, "0")} ${suffix}` : `${h12} ${suffix}`;
}
function daysLabel(days) {
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  if (sorted.length === 7) return "every day";
  const run = sorted.every((d, i) => i === 0 || d === sorted[i - 1] + 1);
  return run && sorted.length > 2 ? `${DAY_NAMES[sorted[0]]}–${DAY_NAMES[sorted.at(-1)]}` : sorted.map((d) => DAY_NAMES[d]).join(", ");
}

// Instant (same-day local) delivery for this PIN, now. Returns { method } when it can be offered,
// { unavailable } when the PIN is covered but not right now (or not for this cart), or null.
function instantOption({ settings, rule, subtotal, weightGrams, now }) {
  const cfg = settings.instant;
  if (!cfg?.enabled || !rule?.instantAvailable) return null;
  const base = { id: "instant", label: "Instant delivery" };
  const hours = `${clockLabel(cfg.opensAt)}–${clockLabel(cfg.cutoffAt)}, ${daysLabel(cfg.days ?? [])}`;
  if (cfg.maxOrder > 0 && subtotal > cfg.maxOrder) return { unavailable: { ...base, reason: `Instant delivery is for orders up to ₹${(cfg.maxOrder / 100).toLocaleString("en-IN")}.` } };
  if (cfg.maxWeightGrams > 0 && weightGrams > cfg.maxWeightGrams) return { unavailable: { ...base, reason: "This order is too heavy for instant delivery." } };
  const { minutes, day } = istClock(now);
  const open = (cfg.days ?? []).includes(day) && minutes >= toMinutes(cfg.opensAt) && minutes < toMinutes(cfg.cutoffAt);
  if (!open) return { unavailable: { ...base, reason: `Instant delivery runs ${hours}.` } };
  const etaHours = { min: cfg.etaHours.min, max: Math.max(cfg.etaHours.min, cfg.etaHours.max) };
  return {
    method: {
      ...base,
      fee: cfg.fee,
      etaMinDays: 0,
      etaMaxDays: 0,
      etaHours,
      etaLabel: etaHours.max ? `Today, within ${etaHours.min === etaHours.max ? etaHours.max : `${etaHours.min}–${etaHours.max}`} hours` : "Today",
      promisedBy: new Date(now.getTime() + etaHours.max * 3600 * 1000),
      codAvailable: Boolean(cfg.codAvailable),
    },
  };
}

// Exact 6-digit rule beats a 3-digit regional one.
async function findRule(pincode) {
  const rules = await PincodeRule.find({ pincode: { $in: [pincode, pincode.slice(0, 3)] }, isActive: true }).lean();
  return rules.find((r) => r.pincode === pincode) ?? rules[0] ?? null;
}

// Delivery options for a PIN and an order value (paise, after discount). The server always
// recomputes this at order time; what the browser shows is only a preview.
async function quoteDelivery({ pincode, subtotal = 0, weightGrams = 500, now = new Date() }) {
  const settings = await getDeliverySettings();
  const unavailable = (message) => ({ pincode, serviceable: false, codAvailable: false, methods: [], message, cod: { fee: settings.cod.fee, maxOrder: settings.cod.maxOrder } });
  if (!PIN_RE.test(String(pincode))) return unavailable("Enter a valid 6-digit PIN code.");

  const rule = await findRule(pincode);
  if (rule && !rule.serviceable) return unavailable(rule.note || "We don’t deliver to this PIN code yet.");
  if (!rule && !settings.serviceByDefault) return unavailable("We don’t deliver to this PIN code yet.");

  // Local delivery doesn't depend on the couriers, so it is worked out first.
  const instant = instantOption({ settings, rule, subtotal, weightGrams, now });

  let courier = null;
  if (shiprocketConfigured()) {
    try {
      courier = await checkServiceability({ pincode, weightGrams });
    } catch (err) {
      // Shiprocket being down shouldn't stop checkout; fall back to our own rules.
      logger.warn({ err: err.message, pincode }, "Serviceability check failed; using store rules");
    }
    // India Post delivers to every PIN code, so it takes the ones Shiprocket's couriers don't reach.
    if (courier && !courier.serviceable && indiaPostEnabled()) courier = { serviceable: true, codAvailable: getEnv().INDIAPOST_COD, etaDays: null, courier: INDIA_POST };
    if (courier && !courier.serviceable && !instant?.method) return unavailable("Our courier partners don’t deliver to this PIN code yet.");
  }
  const courierServes = !courier || courier.serviceable;

  const standardFee = rule?.standardFee ?? settings.standard.fee;
  const free = settings.freeShippingThreshold > 0 ? subtotal >= settings.freeShippingThreshold : standardFee === 0;
  const eta = rule?.eta?.min ? rule.eta : (courier?.etaDays ?? settings.standard.eta);
  const methods = [];
  if (courierServes) methods.push({ id: "standard", label: "Standard delivery", fee: free ? 0 : standardFee, etaMinDays: eta.min, etaMaxDays: Math.max(eta.min, eta.max) });
  if (courierServes && settings.express.enabled && courier?.courier !== INDIA_POST && (rule?.expressAvailable ?? true)) {
    methods.push({ id: "express", label: "Express delivery", fee: settings.express.fee, etaMinDays: settings.express.eta.min, etaMaxDays: settings.express.eta.max });
  }
  if (instant?.method) methods.push(instant.method);

  const codAvailable = Boolean(settings.cod.enabled && (rule?.codAvailable ?? true) && (courierServes ? (courier ? courier.codAvailable : true) : instant.method.codAvailable));
  const belowMin = settings.minOrder > 0 && subtotal < settings.minOrder;
  return {
    pincode,
    serviceable: true,
    city: rule?.city ?? null,
    state: rule?.state ?? null,
    courier: courierServes ? (courier?.courier ?? null) : null,
    methods,
    // Shown greyed out with the reason (e.g. outside instant-delivery hours).
    unavailableMethods: instant?.unavailable ? [instant.unavailable] : [],
    codAvailable,
    cod: { fee: settings.cod.fee, maxOrder: settings.cod.maxOrder },
    freeShippingThreshold: settings.freeShippingThreshold,
    minOrder: settings.minOrder,
    message: belowMin ? `Minimum order value is ₹${(settings.minOrder / 100).toLocaleString("en-IN")}.` : null,
    belowMinOrder: belowMin,
  };
}

module.exports = { quoteDelivery, instantOption, istClock, PIN_RE };
