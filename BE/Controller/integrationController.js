const integrations = require("../Services/integrations");
const { audit } = require("../Services/audit");

// Admin → Settings → Integrations (Shiprocket, India Post). Secrets are never returned.

function webhookUrls(req) {
  const origin = `${req.protocol}://${req.get("host")}`;
  return { shiprocket: `${origin}/api/webhooks/shipping`, razorpay: `${origin}/api/webhooks/razorpay` };
}

async function get(req, res) {
  res.set("Cache-Control", "no-store");
  res.json({ ...(await integrations.integrationView()), webhooks: webhookUrls(req) });
}

async function update(req, res) {
  const { changed } = await integrations.updateIntegrations(req.body.values, { by: req.user.id });
  // Only which settings changed — never their values.
  if (changed.length) audit(req, { action: "integrations.update", resourceId: "integrations", after: { changed }, summary: `Changed ${changed.join(", ")}` });
  res.json({ ...(await integrations.integrationView()), webhooks: webhookUrls(req), changed });
}

async function test(req, res) {
  const result = req.params.provider === "shiprocket" ? await integrations.testShiprocket() : await integrations.testIndiaPost();
  res.json(result);
}

function generateToken(req, res) {
  res.set("Cache-Control", "no-store");
  res.json({ token: integrations.newWebhookToken() });
}

module.exports = { get, update, test, generateToken };
