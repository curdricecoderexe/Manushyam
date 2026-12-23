// Adds the launch FAQs this store doesn't have yet: `npm run faqs:add`. Existing FAQs are left as they are.
require("dotenv").config({ quiet: true });
const { loadEnv } = require("../Config/env");
const { connectDB, disconnectDB } = require("../Config/db");
const { addMissingFaqs } = require("../Services/seed");

/* eslint-disable no-console -- CLI output */
(async () => {
  await connectDB(loadEnv().MONGODB_URI);
  const added = await addMissingFaqs();
  console.log(added.length ? `Added ${added.length} FAQs:\n- ${added.join("\n- ")}` : "Nothing to add: every launch FAQ is already there.");
  await disconnectDB();
})().catch(async (err) => {
  console.error(`Adding FAQs failed: ${err.message}`);
  await disconnectDB().catch(() => {});
  process.exit(1);
});
