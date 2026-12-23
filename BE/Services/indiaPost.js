const { getEnv } = require("../Config/runtime");
const { Counter, Order } = require("../Models/Order");
const { AppError } = require("../Utils/AppError");
const { logger } = require("../Utils/logger");
const { parseSeries, buildArticleNumber, validArticleNumber } = require("../Utils/articleNumber");
const { istStamp, mobile } = require("./shiprocket");

// India Post (Department of Posts) as a second shipping partner, following the DoP document
// "DoP Integration with Bulk Customers" v6.1:
//   - every parcel carries a 13-character article number (from the series India Post allots, or typed/scanned);
//   - contract customers upload a booking manifest (XML) and download a "latest event" (LE) file for tracking;
//   - the tariff API quotes postage.
// The data exchange needs a contract and a whitelisted server IP. Without INDIAPOST_CUSTOMER_ID everything
// else (article numbers, labels, COD marking) still works and staff move the order's status by hand.

const COURIER = "India Post";
const TIMEOUT_MS = 20000;
// India Post has no documented per-article link, so customers paste the article number on its site.
const TRACKING_URL = "https://www.indiapost.gov.in/";
const SERVICE_NAMES = { SP: "Speed Post", BP: "Business Parcel" };

const indiaPostEnabled = (env = getEnv()) => Boolean(env.INDIAPOST_ENABLED);
const indiaPostApiConfigured = (env = getEnv()) => Boolean(indiaPostEnabled(env) && env.INDIAPOST_CUSTOMER_ID);
const isIndiaPost = (shipment) => shipment?.partner === "india_post";
const isActive = (shipment) => isIndiaPost(shipment) && Boolean(shipment.awb) && !shipment.cancelledAt;

function indiaPostStatus(env = getEnv()) {
  return { enabled: indiaPostEnabled(env), api: indiaPostApiConfigured(env), series: Boolean(env.INDIAPOST_SERIES), cod: Boolean(env.INDIAPOST_COD), service: SERVICE_NAMES[env.INDIAPOST_SERVICE] };
}

// --- Article numbers -------------------------------------------------------------------------------

const used = (articleNumber) => Order.exists({ "shipment.awb": articleNumber });
const seriesFinished = () => new AppError(409, "INDIAPOST_SERIES_FINISHED", "The India Post article number series is used up. Enter a number by hand, or set a new INDIAPOST_SERIES.");

// Next unused number of the allotted series. The counter makes concurrent bookings take different ones.
async function nextArticleNumber() {
  const series = parseSeries(getEnv().INDIAPOST_SERIES);
  if (!series) throw AppError.badRequest("Enter the India Post article number (from the barcode sticker or receipt).", [{ path: "articleNumber", message: "Required" }]);
  for (;;) {
    const { seq } = await Counter.findOneAndUpdate({ _id: series.key }, { $inc: { seq: 1 } }, { upsert: true, new: true });
    const serial = series.start + seq - 1;
    if (serial > series.end) throw seriesFinished();
    const articleNumber = buildArticleNumber(series.prefix, String(serial).padStart(8, "0"));
    if (!(await used(articleNumber))) return articleNumber;
  }
}

// Everything that can be wrong with a booking, checked before the order is touched.
async function assertBookable(order, articleNumber) {
  const env = getEnv();
  if (!indiaPostEnabled(env)) throw new AppError(503, "SHIPPING_UNAVAILABLE", "India Post isn’t enabled. Turn it on in Admin → Settings → Shipping integrations.");
  const s = order.shipment ?? {};
  if (!s.cancelledAt && (s.shipmentId || (s.awb && !isIndiaPost(s)))) throw new AppError(409, "OTHER_COURIER", "Another courier is already booked for this order. Cancel that booking first.");
  if (isActive(s)) return;
  if (order.paymentMethod === "cod" && !env.INDIAPOST_COD) throw new AppError(409, "INDIAPOST_NO_COD", "India Post isn’t set up to collect cash (INDIAPOST_COD). Ship this COD order with another courier.");
  if (articleNumber) {
    if (!validArticleNumber(articleNumber)) throw AppError.badRequest("That isn’t a valid India Post article number. Check it against the barcode, e.g. EK123456785IN.", [{ path: "articleNumber", message: "Check the number" }]);
    if (await used(articleNumber)) throw new AppError(409, "ARTICLE_NUMBER_USED", "That article number is already on another shipment.", [{ path: "articleNumber", message: "Already used" }]);
    return;
  }
  const series = parseSeries(env.INDIAPOST_SERIES);
  if (!series) throw AppError.badRequest("Enter the India Post article number (from the barcode sticker or receipt).", [{ path: "articleNumber", message: "Required" }]);
  const counter = await Counter.findById(series.key).lean();
  if (series.start + (counter?.seq ?? 0) > series.end) throw seriesFinished();
}

// --- Data exchange with India Post ------------------------------------------------------------------

async function call(url, init, what) {
  let res;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    logger.error({ err: err.message, what }, "India Post unreachable");
    throw new AppError(502, "SHIPPING_PROVIDER_ERROR", "India Post didn’t respond. Please try again.");
  }
  const text = await res.text();
  if (!res.ok) {
    logger.error({ status: res.status, what }, "India Post request failed");
    throw new AppError(502, "SHIPPING_PROVIDER_ERROR", res.status === 401 || res.status === 403 ? "India Post refused the request. Check that this server’s public IP is whitelisted." : `India Post returned an error (${res.status}).`);
  }
  return text;
}

const XML_ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
// eslint-disable-next-line no-control-regex -- control characters aren't allowed in XML
const xml = (v, max) => [...String(v ?? "").replace(/[\u0000-\u001F\u007F]+/g, " ").trim()].slice(0, max).join("").replace(/[&<>"']/g, (c) => XML_ENTITIES[c]);

// Section 6.1 of the DoP document: one <manifestDetail> per article.
function bookingXml(order) {
  const a = order.address;
  const s = order.shipment;
  const cod = order.paymentMethod === "cod";
  return `<?xml version="1.0" encoding="UTF-8"?>
<BookingManifest>
<manifestDetail>
<consigneeAddress>
<name>${xml(a.fullName, 50)}</name>
<address1>${xml(a.line1, 100)}</address1>
<address2>${xml(a.line2, 100)}</address2>
<address3>${xml(a.landmark, 100)}</address3>
<city>${xml(a.city, 50)}</city>
<pincode>${xml(a.pincode, 6)}</pincode>
<CountryCode>IN</CountryCode>
<MobileNo>${xml(mobile(a.phone), 15)}</MobileNo>
</consigneeAddress>
<shipmentPackageInfo>
<articleNumber>${xml(s.awb, 13)}</articleNumber>
<referenceNumber>${xml(order.orderNumber, 50)}</referenceNumber>
<ShipmentMethodOfPayment>${cod ? "COD" : "CONTRACT"}</ShipmentMethodOfPayment>
<CashOnDeliveryCharge>
<chargeOrAllowance>CHARGE</chargeOrAllowance>
<monetaryAmount currencyISOCode="INR">${cod ? (order.amounts.total / 100).toFixed(2) : "0.00"}</monetaryAmount>
</CashOnDeliveryCharge>
<shipmentPackageActualGrossWeight>
<weightValue unitOfMeasure="KG">${(Math.max(1, s.weightGrams ?? 0) / 1000).toFixed(3)}</weightValue>
</shipmentPackageActualGrossWeight>
<insuredValue>0.00</insuredValue>
<ProofOfDelivery>N</ProofOfDelivery>
</shipmentPackageInfo>
</manifestDetail>
</BookingManifest>
`;
}

// "DDMMYYYY" in India time.
function istDate(date) {
  const [y, m, d] = istStamp(date).slice(0, 10).split("-");
  return `${d}${m}${y}`;
}

async function uploadBooking(order) {
  const env = getEnv();
  const now = new Date();
  const time = istStamp(now).slice(11).replace(":", "") + String(now.getUTCSeconds()).padStart(2, "0");
  const fileName = `${env.INDIAPOST_BOOKING_OFFICE_ID}_${env.INDIAPOST_CUSTOMER_ID}_${env.INDIAPOST_CONTRACT_NO}_${env.INDIAPOST_SERVICE}_${order.orderNumber}_${istDate(now)}${time}.xml`;
  const form = new FormData();
  form.append("file", new Blob([bookingXml(order)], { type: "application/xml" }), fileName);
  const reply = await call(`${env.INDIAPOST_API_URL}/upload`, { method: "POST", body: form }, "booking upload");
  // The reply format isn't documented; a 200 that talks about an error isn't an accepted booking.
  if (/\b(error|invalid|fail(ed|ure)?|reject(ed)?)\b/i.test(reply)) throw new AppError(502, "SHIPPING_PROVIDER_ERROR", `India Post rejected the booking: ${reply.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160)}`);
}

const unescapeXml = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

// Section 6.2: flat <ArticleDetails> blocks, dates as DDMMYYYY and times as HHMMSS (India time).
function parseLatestEvents(text) {
  const out = [];
  for (const [, block] of String(text).matchAll(/<ArticleDetails>([\s\S]*?)<\/ArticleDetails>/g)) {
    const get = (tag) => {
      const m = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(block);
      return m ? unescapeXml(m[1]).trim() : "";
    };
    const articleNumber = get("ArticleNumber").toUpperCase();
    const code = get("EventCode").toUpperCase();
    const d = /^(\d{2})(\d{2})(\d{4})$/.exec(get("EventDate"));
    const t = /^(\d{2})(\d{2})(\d{2})$/.exec(get("EventTime").padStart(6, "0"));
    const at = d && t ? new Date(`${d[3]}-${d[2]}-${d[1]}T${t[1]}:${t[2]}:${t[3]}+05:30`) : null;
    if (!articleNumber || !code || !at || Number.isNaN(at.getTime())) continue;
    const reason = get("NonDelReason");
    const description = get("EventDescription") || code;
    out.push({ articleNumber, code, at, status: description.slice(0, 60), location: get("EventOfficeName").slice(0, 80), activity: (reason ? `${description}: ${reason}` : description).slice(0, 200) });
  }
  return out;
}

// Latest event of every article, from today's and yesterday's files (a file can land after midnight).
async function latestEvents(now = new Date()) {
  const env = getEnv();
  const byArticle = new Map();
  for (const date of [new Date(now.getTime() - 24 * 3600 * 1000), now]) {
    const qs = new URLSearchParams({ Cust_Id: env.INDIAPOST_CUSTOMER_ID, Event_Code: "LE", Event_Date: istDate(date) });
    for (const e of parseLatestEvents(await call(`${env.INDIAPOST_API_URL}/download?${qs}`, { method: "GET" }, "event download"))) {
      const prev = byArticle.get(e.articleNumber);
      if (!prev || e.at >= prev.at) byArticle.set(e.articleNumber, e);
    }
  }
  return byArticle;
}

// Section 6.3 event codes → our order status. BEAT_DELIVERY is only a hint: the document says an
// ITEM_DELIVERY always follows, so "delivered" waits for that.
const IN_TRANSIT = new Set(["ITEM_BOOK", "ITEM_PICKUP", "ITEM_BAGGING", "ITEM_DISPATCH", "ITEM_RECEIVE", "ITEM_MISSENT", "ITEM_REDIRECT", "ITEM_ONHOLD", "BAG_CLOSE", "BAG_DISPATCH", "BAG_OPEN", "TMO_RECEIVE"]);
function mapEvent(code) {
  if (code === "ITEM_DELIVERY") return { target: "delivered", alert: null };
  if (code === "ITEM_RETURN") return { target: "rto", alert: null };
  if (code === "BEAT_DISPATCH") return { target: "out_for_delivery", alert: null };
  if (code === "ITEM_NONDELIVER") return { target: null, alert: { kind: "ndr", title: "Delivery attempt failed" } };
  if (code === "ITEM_CANCEL") return { target: null, alert: { kind: "cancelled", title: "Booking cancelled at India Post" } };
  return { target: IN_TRANSIT.has(code) ? "shipped" : null, alert: null };
}

// Postage in paise (base tariff + tax) for a weight and box, or an error explaining why there is none.
async function tariff({ pincode, weightGrams, box }) {
  const env = getEnv();
  const body = { service: env.INDIAPOST_SERVICE, sourcepin: env.INDIAPOST_SENDER_PIN, destinationpin: pincode, weight: String(Math.ceil(weightGrams)), length: String(Math.ceil(box.lengthCm)), breadth: String(Math.ceil(box.breadthCm)), height: String(Math.ceil(box.heightCm)) };
  const text = await call(env.INDIAPOST_TARIFF_URL, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) }, "tariff");
  let row;
  try {
    row = [JSON.parse(text)].flat()[0];
  } catch {
    row = null;
  }
  const base = Number(row?.["Base Tariff"]);
  if (row?.["Validation Status"] !== "Valid Input" || !Number.isFinite(base)) throw new AppError(502, "SHIPPING_PROVIDER_ERROR", `India Post couldn’t quote this parcel${row?.["Validation Status"] ? `: ${String(row["Validation Status"]).slice(0, 120)}` : "."}`);
  return { amount: Math.round((base + (Number(row["Service Tax"]) || 0)) * 100), chargeableWeightGrams: Number(row["Chargeable Weight"]) || null };
}

module.exports = {
  COURIER,
  TRACKING_URL,
  SERVICE_NAMES,
  indiaPostEnabled,
  indiaPostApiConfigured,
  indiaPostStatus,
  isIndiaPost,
  isActive,
  nextArticleNumber,
  assertBookable,
  bookingXml,
  uploadBooking,
  parseLatestEvents,
  latestEvents,
  mapEvent,
  tariff,
};
