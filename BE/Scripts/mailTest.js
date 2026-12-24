// Checks the Gmail/SMTP settings in .env and sends one test email:
//   npm run mail:test                 → sends to SUPPORT_EMAIL
//   npm run mail:test -- you@x.com    → sends to that address
require("dotenv").config({ quiet: true });
const { loadEnv } = require("../Config/env");
const { setEnv } = require("../Config/runtime");

/* eslint-disable no-console -- CLI output */
(async () => {
  const env = loadEnv();
  setEnv(env);
  if (!env.mailEnabled) throw new Error("SMTP_USER and SMTP_PASS are empty in BE/.env — emails are only logged.");
  const { verifyTransport, sendMail } = require("../Services/mailer");
  console.log(`Logging in to ${env.SMTP_HOST}:${env.SMTP_PORT} as ${env.SMTP_USER}…`);
  await verifyTransport();
  const to = process.argv[2] || env.SUPPORT_EMAIL;
  await sendMail({
    to,
    subject: "Manushyam test email",
    heading: "Email is working",
    bodyHtml: `<p style="margin:0">This test was sent from ${env.MAIL_FROM.replace(/</g, "&lt;")} via ${env.SMTP_HOST}.</p>`,
    text: `Email is working. Sent from ${env.MAIL_FROM} via ${env.SMTP_HOST}.`,
  });
  console.log(`OK — test email sent to ${to} (check spam if it isn't in the inbox).`);
})().catch((err) => {
  console.error(`Mail test failed: ${err.message}`);
  if (/535|Username and Password not accepted/i.test(err.message)) {
    console.error("Gmail rejected the login: SMTP_PASS must be an App Password (https://myaccount.google.com/apppasswords), with 2-Step Verification on.");
  }
  process.exit(1);
});
