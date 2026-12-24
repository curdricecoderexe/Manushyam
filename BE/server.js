require("dotenv").config();

const { loadEnv, configWarnings } = require("./Config/env");
const { connectDB, disconnectDB } = require("./Config/db");
const { ensureIndexes } = require("./Config/indexes");
const { createApp } = require("./app");
const { attachSocketServer } = require("./Sockets");
const { logger } = require("./Utils/logger");
const { razorpayConfigured, razorpayMode } = require("./Services/razorpay");
const { loadIntegrationOverrides, startIntegrationSync } = require("./Services/integrations");
const { seedIfEmpty } = require("./Services/seed");
const { seedSettingsFromEnv: seedSecuritySettingsFromEnv } = require("./Services/security");

async function start() {
  const env = loadEnv();
  for (const warning of configWarnings(env)) logger.warn(warning);
  await connectDB(env.MONGODB_URI);
  await ensureIndexes();
  if (env.SEED_ON_EMPTY) {
    const created = await seedIfEmpty().catch((err) => logger.error({ err: err.message }, "Couldn't load the launch catalogue"));
    if (created) logger.info({ created }, "Empty store: launch catalogue loaded");
  }
  // One-time seed of the admin-settable security settings from env, so an upgrade keeps today's
  // customer-OTP behaviour; the admin then changes it from Admin → Security.
  await seedSecuritySettingsFromEnv(env).catch((err) => logger.warn({ err: err.message }, "Couldn't seed security settings"));

  const app = createApp(env);
  // Shiprocket / India Post settings saved from the admin panel win over the environment.
  await loadIntegrationOverrides({ force: true }).catch((err) => logger.error({ err: err.message }, "Couldn't load saved integration settings — using the environment"));
  startIntegrationSync();
  const server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT, env: env.NODE_ENV, payments: razorpayConfigured(env) ? `razorpay (${razorpayMode(env)})` : "cod only" }, "Manushyam API listening");
  });
  // Live chat + notification push share the HTTP server (path /socket.io).
  const io = attachSocketServer(server, env);

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "Shutting down");
    const force = setTimeout(() => {
      logger.error("Forced shutdown after 10s");
      process.exit(1);
    }, 10000);
    force.unref();
    // Closes sockets and the HTTP server (in-flight requests finish first).
    io.close(async () => {
      await disconnectDB();
      process.exit(0);
    });
  }

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

process.on("unhandledRejection", (reason) => {
  logger.fatal({ err: reason }, "Unhandled promise rejection");
  process.exit(1);
});
process.on("uncaughtException", (err) => {
  logger.fatal({ err }, "Uncaught exception");
  process.exit(1);
});

start().catch((err) => {
  logger.fatal({ err: err.message }, "Failed to start");
  process.exit(1);
});
