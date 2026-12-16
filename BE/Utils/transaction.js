const mongoose = require("mongoose");

const BUDGET_MS = 15 * 1000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const hasLabel = (err, label) => Boolean(err?.hasErrorLabel?.(label) || err?.errorLabels?.includes?.(label));
// "Full jitter" backoff: 0–(4 ms · 2^attempt), capped at 250 ms.
const backoff = (attempt) => Math.random() * Math.min(250, 4 * 2 ** attempt);

async function commit(session) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await session.commitTransaction();
    } catch (err) {
      // The commit may or may not have landed (e.g. a failover): committing again is safe and settles it.
      if (hasLabel(err, "UnknownTransactionCommitResult") && attempt < 4) continue;
      throw err;
    }
  }
}

// Runs fn(session) in a MongoDB transaction and retries it when it loses a write conflict.
// The driver's own withTransaction retries at once, in a tight loop: when dozens of checkouts take
// stock from one product, they keep aborting one another (100 at once took 3 s). Here each loser
// waits a short random time first, so they take turns. fn may run more than once: it must only
// touch the database through the session.
async function withTransaction(fn, { budgetMs = BUDGET_MS } = {}) {
  const session = await mongoose.startSession();
  const started = Date.now();
  try {
    for (let attempt = 1; ; attempt += 1) {
      session.startTransaction();
      try {
        const out = await fn(session);
        await commit(session);
        return out;
      } catch (err) {
        if (session.inTransaction()) await session.abortTransaction().catch(() => {});
        if (hasLabel(err, "TransientTransactionError") && Date.now() - started < budgetMs) {
          await sleep(backoff(attempt));
          continue;
        }
        throw err;
      }
    }
  } finally {
    await session.endSession();
  }
}

module.exports = { withTransaction };
