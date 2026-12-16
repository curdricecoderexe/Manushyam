import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.mjs"],
    testTimeout: 30000,
    hookTimeout: 120000,
    fileParallelism: false,
    coverage: {
      provider: "v8",
      include: ["Config/**", "Controller/**", "Middleware/**", "Models/**", "Routes/**", "Services/**", "Utils/**", "app.js"],
      // Measured 2026-12-14: 91 / 78 / 93 / 95 overall. Money and identity code is held higher.
      thresholds: {
        statements: 88,
        branches: 75,
        functions: 90,
        lines: 92,
        "Services/{orders,razorpay,webhooks,inventory,tokens,otp,pricing}.js": { lines: 90, functions: 90 },
        "Controller/{orderController,authController,webhookController}.js": { lines: 90 },
        "Middleware/{auth,validate,sanitize}.js": { lines: 90 },
      },
    },
  },
});
