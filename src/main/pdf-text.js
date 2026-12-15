/**
 * Extract plain text from a PDF Buffer in Electron's main process.
 *
 * pdf-parse bundles an old pdf.js that treats any environment with
 * `window` + `document` as a browser. Electron's main process can expose an
 * incomplete DOM, which then crashes with: "HTMLElement is not defined".
 * We force a Node-like environment for the duration of the parse.
 */

let parseLock = Promise.resolve();

function withPdfJsSafeGlobals(fn) {
  const g = globalThis;
  const snapshot = {
    window: Object.prototype.hasOwnProperty.call(g, "window") ? g.window : undefined,
    document: Object.prototype.hasOwnProperty.call(g, "document") ? g.document : undefined,
    HTMLElement: Object.prototype.hasOwnProperty.call(g, "HTMLElement") ? g.HTMLElement : undefined,
    HTMLCanvasElement: Object.prototype.hasOwnProperty.call(g, "HTMLCanvasElement")
      ? g.HTMLCanvasElement
      : undefined,
    hadWindow: "window" in g,
    hadDocument: "document" in g,
  };

  // Hide incomplete DOM so pdf.js sets hasDOM=false and skips HTMLElement patches.
  try {
    g.window = undefined;
  } catch (_) { /* ignore */ }
  try {
    g.document = undefined;
  } catch (_) { /* ignore */ }

  if (typeof g.HTMLElement === "undefined") {
    g.HTMLElement = class HTMLElement {};
  }
  if (typeof g.HTMLCanvasElement === "undefined") {
    g.HTMLCanvasElement = class HTMLCanvasElement {};
  }

  return Promise.resolve()
    .then(() => fn())
    .finally(() => {
      try {
        if (snapshot.hadWindow) g.window = snapshot.window;
        else delete g.window;
      } catch (_) { /* ignore */ }
      try {
        if (snapshot.hadDocument) g.document = snapshot.document;
        else delete g.document;
      } catch (_) { /* ignore */ }
      try {
        if (snapshot.HTMLElement !== undefined) g.HTMLElement = snapshot.HTMLElement;
      } catch (_) { /* ignore */ }
      try {
        if (snapshot.HTMLCanvasElement !== undefined) {
          g.HTMLCanvasElement = snapshot.HTMLCanvasElement;
        }
      } catch (_) { /* ignore */ }
    });
}

/**
 * @param {Buffer} buffer
 * @returns {Promise<{ text: string, numpages: number }>}
 */
function extractPdfText(buffer) {
  const run = parseLock.then(() =>
    withPdfJsSafeGlobals(async () => {
      const pdfParse = require("pdf-parse");
      const parsed = await pdfParse(buffer);
      return {
        text: String(parsed?.text || ""),
        numpages: Number(parsed?.numpages) || 0,
      };
    })
  );

  // Keep a serial queue so overlapping uploads don't clobber globals mid-parse.
  parseLock = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

module.exports = { extractPdfText };
