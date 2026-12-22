const { app } = require("electron");

// ── Linux GPU process crash workaround ──
// On many Linux setups (Wayland, X11 without GPU drivers, Docker, headless,
// or systems with broken Mesa/NVIDIA stacks), Chromium's GPU process crashes
// on startup with:
//   FATAL:gpu_data_manager_impl_private.cc(448)] GPU process isn't usable.
// This kills the entire app and can leave orphan helper processes that
// exhaust the X11 client limit, producing "Maximum number of clients reached".
//
// Disabling hardware acceleration and the GPU subprocess forces Chromium to
// render via the CPU (SwiftShader). OpenCluely's UI is light enough that
// this is imperceptible, and it eliminates the GPU crash entirely.
function applyChromeFlags() {
  if (process.platform === "darwin") {
    // Chromium 122 (Electron 29) gates ScreenCaptureKit loopback behind this flag.
    const enabled = app.commandLine.getSwitchValue("enable-features");
    app.commandLine.appendSwitch("enable-features",
      [enabled, "MacLoopbackAudioForScreenShare"].filter(Boolean).join(","));
  }

  if (process.platform === "linux") {
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch("disable-gpu");
    app.commandLine.appendSwitch("disable-gpu-compositing");
    app.commandLine.appendSwitch("disable-software-rasterizer");
    app.commandLine.appendSwitch("disable-gpu-sandbox");
    // On X11 only; harmless on Wayland. Prevents Chromium from spawning a
    // compositor process that adds another X11 client.
    app.commandLine.appendSwitch("in-process-gpu");
  }

  // Keep Chromium network noise out of the terminal; app-level logs still go through Winston.
  app.commandLine.appendSwitch("log-level", "3");
  app.commandLine.appendSwitch("disable-background-networking");
  app.commandLine.appendSwitch("disable-component-update");
  app.commandLine.appendSwitch("disable-domain-reliability");
  app.commandLine.appendSwitch("no-pings");
}

module.exports = { applyChromeFlags };
