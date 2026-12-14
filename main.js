const path = require("path");
const { app } = require("electron");
const { ENV_PATH } = require("./src/main/env");
require("dotenv").config({ path: ENV_PATH });
const { applyChromeFlags } = require("./src/main/chrome-flags");
applyChromeFlags();

const logger = require("./src/core/logger").createServiceLogger("MAIN");

// ── Global crash guard ──
// Speech may spawn the local Whisper CLI. Keep subprocess failures from
// becoming uncaught exceptions that terminate the app; the speech service
// reports capture and recognition errors through its UI events.
process.on("uncaughtException", (err) => {
  logger.error("Uncaught exception (kept alive)", {
    error: err && err.message,
    stack: err && err.stack,
  });
});
process.on("unhandledRejection", (reason) => {
  logger.error("Unhandled rejection (kept alive)", {
    reason: String((reason && reason.message) || reason),
  });
});

const { ApplicationController } = require("./src/main/application-controller");

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  const controller = new ApplicationController();
  // Register early on macOS so open-url works before ready.
  if (process.defaultApp) {
    if (process.argv.length >= 2) {
      app.setAsDefaultProtocolClient("opencluely", process.execPath, [path.resolve(process.argv[1])]);
    }
  } else {
    app.setAsDefaultProtocolClient("opencluely");
  }
  app.on("second-instance", (_event, argv) => controller.handleSecondInstance(argv));
}
