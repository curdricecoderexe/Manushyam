const PDFDocument = require("pdfkit");
const { getEnv } = require("../Config/runtime");
const { drawCode128 } = require("../Utils/code128");
const { SERVICE_NAMES } = require("./indiaPost");

// 4 × 6 inch address label (thermal-printer size) with the article number as a Code 128 barcode.
function buildIndiaPostLabel(order) {
  const env = getEnv();
  const s = order.shipment;
  const a = order.address;

  const W = 288;
  const H = 432;
  const M = 16;
  const width = W - 2 * M;
  const doc = new PDFDocument({ size: [W, H], margin: M, info: { Title: `India Post label ${s.awb}`, Author: env.INVOICE_LEGAL_NAME } });
  const chunks = [];
  doc.on("data", (c) => chunks.push(c));
  const done = new Promise((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  const rule = (y) => doc.moveTo(M, y).lineTo(W - M, y).lineWidth(0.8).strokeColor("#000").stroke();
  // Fixed boxes with clipped text, so a long address can never push the label onto a second page.
  const block = (text, y, height, { size = 10, bold = false, ...opts } = {}) => doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(size).fillColor("#000").text(text, M, y, { width, height, ellipsis: true, ...opts });

  block(`INDIA POST · ${(SERVICE_NAMES[s.service] ?? SERVICE_NAMES.SP).toUpperCase()}`, 14, 18, { size: 13, bold: true, align: "center" });
  drawCode128(doc, s.awb, { x: M, y: 36, width, height: 52 });
  block(s.awb, 92, 16, { size: 13, bold: true, align: "center", characterSpacing: 1.5 });
  rule(112);
  block("TO", 118, 10, { size: 8, bold: true });
  block(a.fullName, 129, 17, { size: 13, bold: true });
  block([a.line1, a.line2, a.landmark].filter(Boolean).join(", "), 147, 52, { size: 10.5 });
  block(`${a.city}, ${a.state}`, 202, 14, { size: 10.5 });
  block(`PIN ${a.pincode}`, 217, 20, { size: 16, bold: true });
  block(`Phone: ${a.phone}`, 237, 14);
  rule(255);
  const cod = order.paymentMethod === "cod";
  block(cod ? `COD · COLLECT Rs. ${(order.amounts.total / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })}` : "PREPAID · DO NOT COLLECT CASH", 262, 18, { size: cod ? 14 : 12, bold: true, align: "center" });
  rule(284);
  block(`Order ${order.orderNumber}   ·   ${((s.weightGrams ?? 0) / 1000).toFixed(3)} kg${s.box ? `   ·   ${s.box.lengthCm} x ${s.box.breadthCm} x ${s.box.heightCm} cm` : ""}`, 291, 12, { size: 8.5 });
  if (env.INDIAPOST_CONTRACT_NO) block(`Contract ${env.INDIAPOST_CONTRACT_NO}${env.INDIAPOST_CUSTOMER_ID ? ` · Customer ${env.INDIAPOST_CUSTOMER_ID}` : ""}`, 304, 12, { size: 8.5 });
  rule(320);
  block("FROM (if undelivered, return to)", 326, 10, { size: 8, bold: true });
  block(env.INVOICE_LEGAL_NAME, 338, 13, { size: 10, bold: true });
  block(env.INVOICE_ADDRESS, 351, 36, { size: 9 });
  block(`PIN ${env.INDIAPOST_SENDER_PIN}${env.INDIAPOST_SENDER_PHONE ? ` · Phone: ${env.INDIAPOST_SENDER_PHONE}` : ""}`, 390, 13, { size: 9 });
  doc.end();
  return done;
}

module.exports = { buildIndiaPostLabel };
