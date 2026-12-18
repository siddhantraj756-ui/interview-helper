'use strict';

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', 'webapp');
const existing = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const spriteStart = existing.indexOf('<svg width="0"');
const spriteEnd = existing.indexOf('</svg>', spriteStart) + '</svg>'.length;
if (spriteStart < 0) throw new Error('sprite not found');
const sprite = existing.slice(spriteStart, spriteEnd);

const SITE = 'https://interview-helper.siddhant-raj756.workers.dev/';
const GH = 'https://github.com/siddhantraj756-ui/interview-helper';
const RELEASES = `${GH}/releases/latest`;
const KODRISE = 'https://www.kodrise.com/';

const faqEntities = [
  {
    q: 'Is OpenCluely really invisible during screen sharing?',
    a: 'On Windows and macOS, yes. Overlay windows are excluded from capture in Zoom, Google Meet, Microsoft Teams, Discord, and OBS. The app can also auto-hide when a screen share starts. Linux does not offer this OS API, so the overlay is visible there — share a single window instead of the full screen.',
  },
  {
    q: 'Do I need an API key?',
    a: 'Only if you use BYOK. Add your own OpenAI or Gemini key in Settings and the app talks to those providers directly. With OpenCluely Pro (Managed AI), you log in and use platform-hosted AI without your own LLM key.',
  },
  {
    q: 'Is there a subscription?',
    a: 'Yes. OpenCluely Pro is ₹499 for 30 days via Razorpay after you sign in with Clerk. It unlocks Managed AI answers and managed cloud speech when configured. The desktop app itself stays free and open source; BYOK still works without paying.',
  },
  {
    q: 'What is Managed AI?',
    a: 'Managed AI means OpenCluely hosts the model access on its API after you log in and hold an active Pro entitlement (or complimentary access). Requests go through the OpenCluely service. BYOK remains available as a fallback for everyone.',
  },
  {
    q: 'Does OpenCluely support BYOK?',
    a: 'Yes. Bring your own OpenAI or Gemini key anytime — no account required. Local Whisper and your own Azure Speech key are also supported for voice. BYOK is not the only mode: Pro adds Managed AI on top.',
  },
  {
    q: 'Is voice input required?',
    a: 'No. Use screenshots and chat alone. For speech, choose local Whisper, Azure BYOK, or Managed cloud speech when you are entitled. If no speech provider is set, the mic hides itself.',
  },
  {
    q: 'Which platforms are supported?',
    a: 'Windows and Linux ship pre-built installers (.exe, .deb, AppImage). macOS builds ship as unsigned DMGs from GitHub Actions — first open with Right-click → Open (Gatekeeper). You can also build from source with ./setup.sh.',
  },
  {
    q: 'Is my data collected?',
    a: 'OpenCluely ships with no product telemetry. BYOK sends prompts only to the provider you configure. Managed AI and managed speech send requests to the OpenCluely API (and then to platform AI/speech providers) while you are entitled. Session UI stays on your device.',
  },
  {
    q: 'Is OpenCluely free?',
    a: 'The app is free and open source (Apache-2.0). AI can run free via BYOK (you pay your provider, Gemini has a free tier). Optional OpenCluely Pro is ₹499 / 30 days for Managed AI and managed speech.',
  },
  {
    q: 'Does it work with HackerRank, LeetCode, and CodeSignal?',
    a: 'Screenshot capture works in any app you can see — HackerRank, LeetCode, CodeSignal, CoderPad, your editor, a PDF, or slides. The image goes to the model for vision analysis (BYOK or Managed).',
  },
  {
    q: 'Is OpenCluely a Cluely alternative?',
    a: 'Yes. It is an open-source stealth interview overlay with voice, screenshots, and streamed answers. Unlike closed paid clones, you can use BYOK for free or subscribe to OpenCluely Pro for Managed AI.',
  },
  {
    q: 'Will it get me caught in an interview?',
    a: 'OpenCluely is intended for learning, practice, and authorized use. Always follow the rules of any interview you take. Proctoring (eye tracking, clipboard monitors, AI-text checks) can still flag improper use regardless of overlay invisibility.',
  },
];

function faqJsonLd() {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqEntities.map((item) => ({
      '@type': 'Question',
      name: item.q,
      acceptedAnswer: { '@type': 'Answer', text: item.a },
    })),
  };
}

function faqHtml() {
  return faqEntities
    .map(
      (item) => `          <details>
            <summary>${escapeHtml(item.q)}<svg class="ic chev"><use href="#i-arrow"/></svg></summary>
            <p>${escapeHtml(item.a)}</p>
          </details>`
    )
    .join('\n');
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function ld(obj) {
  return `  <script type="application/ld+json">\n${JSON.stringify(obj, null, 2)}\n  </script>`;
}

const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="theme-color" content="#000000" />
  <meta name="color-scheme" content="dark light" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <meta name="format-detection" content="telephone=no" />

  <title>OpenCluely — Invisible AI Interview Copilot (BYOK or Managed Pro)</title>
  <meta name="description" content="OpenCluely is the invisible AI interview copilot for Zoom, Meet, Teams, Discord, and OBS. Use your own OpenAI or Gemini keys free (BYOK), or subscribe to OpenCluely Pro (₹499 / 30 days) for Managed AI and cloud speech. Open source. Windows, macOS, Linux." />
  <meta name="keywords" content="OpenCluely, Cluely alternative, AI interview copilot, invisible overlay, BYOK, Managed AI, OpenCluely Pro, Gemini, OpenAI, Zoom invisible, Meet invisible, Teams invisible, coding interview AI, LeetCode AI, stealth overlay, Kodrise Tech" />
  <meta name="author" content="Kodrise Tech" />
  <meta name="creator" content="Kodrise Tech" />
  <meta name="publisher" content="OpenCluely" />
  <meta name="application-name" content="OpenCluely" />
  <meta name="generator" content="OpenCluely static site" />
  <meta name="rating" content="General" />
  <meta name="distribution" content="Global" />
  <meta name="revisit-after" content="7 days" />
  <meta name="category" content="Software, Developer Tools, AI Assistant, Coding Interview" />
  <meta name="copyright" content="Apache-2.0 - Kodrise Tech" />

  <link rel="canonical" href="${SITE}" />
  <link rel="alternate" hreflang="en" href="${SITE}" />
  <link rel="alternate" hreflang="x-default" href="${SITE}" />
  <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1" />
  <meta name="googlebot" content="index, follow" />
  <meta name="bingbot" content="index, follow" />
  <meta name="referrer" content="strict-origin-when-cross-origin" />

  <link rel="icon" type="image/svg+xml" href="favicon.svg" />
  <link rel="icon" type="image/png" sizes="32x32" href="favicon-32.png" />
  <link rel="icon" type="image/png" sizes="16x16" href="favicon-16.png" />
  <link rel="apple-touch-icon" sizes="180x180" href="apple-touch-icon.png" />
  <link rel="mask-icon" href="favicon.svg" color="#000000" />
  <link rel="manifest" href="manifest.webmanifest" />

  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="OpenCluely" />
  <meta property="og:locale" content="en_US" />
  <meta property="og:title" content="OpenCluely — Invisible AI Interview Copilot" />
  <meta property="og:description" content="Stealth overlay for interviews. Free BYOK with OpenAI or Gemini, or OpenCluely Pro (₹499 / 30 days) for Managed AI. Hidden from Zoom, Meet, Teams, Discord, and OBS." />
  <meta property="og:url" content="${SITE}" />
  <meta property="og:image" content="${SITE}og-image.png" />
  <meta property="og:image:secure_url" content="${SITE}og-image.png" />
  <meta property="og:image:type" content="image/png" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="OpenCluely invisible AI interview overlay" />
  <meta property="og:video" content="https://github.com/user-attachments/assets/896a7140-1e85-405d-bfbe-e05c9f3a816b" />
  <meta property="og:video:type" content="video/mp4" />
  <meta property="og:video:width" content="1280" />
  <meta property="og:video:height" content="720" />

  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:site" content="@KodriseTech" />
  <meta name="twitter:creator" content="@KodriseTech" />
  <meta name="twitter:title" content="OpenCluely — Invisible AI Interview Copilot" />
  <meta name="twitter:description" content="BYOK free with OpenAI or Gemini, or Pro Managed AI for ₹499 / 30 days. Stealth overlay for Zoom, Meet, Teams, Discord, OBS." />
  <meta name="twitter:image" content="${SITE}og-image.png" />
  <meta name="twitter:image:alt" content="OpenCluely overlay staying hidden from screen share" />
  <meta name="twitter:domain" content="interview-helper.siddhant-raj756.workers.dev" />
  <meta name="twitter:label1" content="Plans" />
  <meta name="twitter:data1" content="Free BYOK · Pro ₹499/30d" />
  <meta name="twitter:label2" content="Platforms" />
  <meta name="twitter:data2" content="Windows, macOS, Linux" />
  <meta name="twitter:label3" content="License" />
  <meta name="twitter:data3" content="Apache-2.0" />

  <meta property="article:author" content="Kodrise Tech" />
  <meta property="article:publisher" content="${KODRISE}" />
  <meta name="application-version" content="1.0.26" />

  <link rel="preload" href="style.css" as="style" />
  <link rel="preload" href="og-image.png" as="image" type="image/png" />
  <link rel="preconnect" href="https://github.com" />
  <link rel="preconnect" href="https://api.github.com" />
  <link rel="dns-prefetch" href="https://github.com" />
  <link rel="dns-prefetch" href="https://api.github.com" />
  <link rel="stylesheet" href="style.css" />

${ld({
  '@context': 'https://schema.org',
  '@type': 'WebSite',
  name: 'OpenCluely',
  alternateName: 'OpenCluely AI Interview Copilot',
  url: SITE,
  description:
    'Invisible AI interview copilot. Free BYOK with OpenAI or Gemini, or OpenCluely Pro for Managed AI.',
  applicationCategory: 'DeveloperApplication',
  operatingSystem: 'Windows, macOS, Linux',
  inLanguage: 'en-US',
  keywords: 'AI interview copilot, Cluely alternative, BYOK, Managed AI, OpenCluely Pro, invisible overlay',
  publisher: {
    '@type': 'Organization',
    name: 'Kodrise Tech',
    url: KODRISE,
    sameAs: [GH],
  },
})}

${ld({
  '@context': 'https://schema.org',
  '@type': 'SoftwareApplication',
  name: 'OpenCluely',
  alternateName: 'OpenCluely AI Interview Copilot',
  applicationCategory: 'DeveloperApplication',
  applicationSubCategory: 'AI Coding Assistant, Interview Preparation',
  operatingSystem: 'Windows 10+, macOS 12+, Ubuntu 20.04+, Debian 11+, Fedora 36+',
  softwareRequirements: 'BYOK OpenAI or Gemini key, or OpenCluely Pro login for Managed AI',
  description:
    'OpenCluely is an open-source invisible AI interview copilot. Use bring-your-own-key (OpenAI or Gemini) for free, or subscribe to OpenCluely Pro (₹499 / 30 days) for Managed AI and managed cloud speech. Stealth overlay for Zoom, Meet, Teams, Discord, and OBS on Windows and macOS.',
  url: SITE,
  sameAs: [GH, KODRISE],
  downloadUrl: RELEASES,
  installUrl: RELEASES,
  softwareVersion: '1.0.26',
  datePublished: '2025-01-01',
  dateModified: '2026-12-18',
  releaseNotes: `${GH}/releases`,
  screenshot: [`${SITE}og-image.png`],
  featureList: [
    'Invisible overlay on Windows and macOS for Zoom, Meet, Teams, Discord, OBS',
    'BYOK with OpenAI and Gemini',
    'OpenCluely Pro Managed AI and managed cloud speech',
    'Voice via Whisper, Azure BYOK, or Managed STT',
    'Screenshot vision analysis without OCR',
    'Streaming answers with session memory',
    'Cross-platform installers for Windows, macOS, Linux',
  ],
  offers: [
    {
      '@type': 'Offer',
      name: 'Free BYOK',
      price: '0',
      priceCurrency: 'INR',
      description: 'Download the app and use your own OpenAI or Gemini API key. No account required.',
      availability: 'https://schema.org/InStock',
      url: RELEASES,
    },
    {
      '@type': 'Offer',
      name: 'OpenCluely Pro',
      price: '499',
      priceCurrency: 'INR',
      priceValidUntil: '2030-12-31',
      description: '₹499 for 30 days. Managed AI and managed cloud speech after Clerk login. BYOK remains available.',
      availability: 'https://schema.org/InStock',
      url: `${SITE}#pricing`,
    },
  ],
  author: { '@type': 'Organization', name: 'Kodrise Tech', url: KODRISE },
  publisher: { '@type': 'Organization', name: 'Kodrise Tech', url: KODRISE },
  license: 'https://www.apache.org/licenses/LICENSE-2.0',
  isAccessibleForFree: true,
  keywords:
    'Cluely alternative, BYOK, Managed AI, OpenCluely Pro, invisible overlay, coding interview AI, OpenAI, Gemini',
})}

${ld({
  '@context': 'https://schema.org',
  '@type': 'Organization',
  name: 'Kodrise Tech',
  url: KODRISE,
  description: 'Maker of OpenCluely, the invisible AI interview copilot with BYOK and Managed Pro.',
  sameAs: [GH, KODRISE, 'https://www.linkedin.com/company/kodrise-tech'],
  owns: { '@type': 'SoftwareApplication', name: 'OpenCluely', url: SITE },
})}

${ld({
  '@context': 'https://schema.org',
  '@type': 'BreadcrumbList',
  itemListElement: [
    { '@type': 'ListItem', position: 1, name: 'Home', item: SITE },
    { '@type': 'ListItem', position: 2, name: 'Features', item: `${SITE}#features` },
    { '@type': 'ListItem', position: 3, name: 'Pricing', item: `${SITE}#pricing` },
    { '@type': 'ListItem', position: 4, name: 'Download', item: `${SITE}#download` },
    { '@type': 'ListItem', position: 5, name: 'FAQ', item: `${SITE}#faq` },
  ],
})}

${ld({
  '@context': 'https://schema.org',
  '@type': 'HowTo',
  name: 'How to use OpenCluely during a coding interview',
  description: 'Ask by voice or screenshot, let BYOK or Managed AI reason, get streamed answers on a stealth overlay.',
  totalTime: 'PT5M',
  step: [
    {
      '@type': 'HowToStep',
      position: 1,
      name: 'Ask',
      text: 'Speak the question or press Cmd/Ctrl+Shift+S to capture the problem.',
      url: `${SITE}#how`,
    },
    {
      '@type': 'HowToStep',
      position: 2,
      name: 'Reason',
      text: 'BYOK (OpenAI/Gemini) or Managed AI reads audio or image with full conversation context.',
      url: `${SITE}#how`,
    },
    {
      '@type': 'HowToStep',
      position: 3,
      name: 'Answer',
      text: 'The reply streams into the overlay with code blocks — hidden from screen share on Windows and macOS.',
      url: `${SITE}#how`,
    },
  ],
})}

${ld({
  '@context': 'https://schema.org',
  '@type': 'VideoObject',
  name: 'OpenCluely staying hidden during a Zoom screen share',
  description: 'Demo of the OpenCluely overlay during a screen share.',
  thumbnailUrl: [`${SITE}og-image.png`],
  uploadDate: '2026-01-01',
  contentUrl: 'https://github.com/user-attachments/assets/896a7140-1e85-405d-bfbe-e05c9f3a816b',
  embedUrl: `${SITE}#demo`,
  encodingFormat: 'video/mp4',
  isAccessibleForFree: true,
  publisher: { '@type': 'Organization', name: 'Kodrise Tech', url: KODRISE },
})}

${ld(faqJsonLd())}

${ld({
  '@context': 'https://schema.org',
  '@type': 'ItemList',
  name: 'OpenCluely features',
  itemListElement: [
    { '@type': 'ListItem', position: 1, name: 'Invisible overlay', url: `${SITE}#features` },
    { '@type': 'ListItem', position: 2, name: 'BYOK OpenAI and Gemini', url: `${SITE}#pricing` },
    { '@type': 'ListItem', position: 3, name: 'OpenCluely Pro Managed AI', url: `${SITE}#pricing` },
    { '@type': 'ListItem', position: 4, name: 'Voice and screenshots', url: `${SITE}#features` },
    { '@type': 'ListItem', position: 5, name: 'Streamed answers', url: `${SITE}#features` },
    { '@type': 'ListItem', position: 6, name: 'Session memory', url: `${SITE}#features` },
  ],
})}
</head>
<body>
  <a class="skip-link" href="#main">Skip to content</a>

  ${sprite}

  <header class="nav" id="nav">
    <div class="nav-inner">
      <a href="#" class="brand" aria-label="OpenCluely home">
        <span class="brand-mark">
          <svg viewBox="0 0 64 64" width="22" height="22" aria-hidden="true"><circle cx="32" cy="32" r="17" fill="none" stroke="currentColor" stroke-width="6"/><circle cx="32" cy="32" r="6" fill="currentColor"/></svg>
        </span>
        OpenCluely
      </a>

      <nav class="nav-links" aria-label="Primary">
        <a href="#features">Features</a>
        <a href="#pricing">Pricing</a>
        <a href="#how">How it works</a>
        <a href="#download">Download</a>
        <a href="#faq">FAQ</a>
      </nav>

      <div class="nav-right">
        <a class="ghost-pill" href="${GH}" target="_blank" rel="noopener" aria-label="Star OpenCluely on GitHub">
          <svg class="ic"><use href="#i-github"/></svg>
          <svg class="ic star-ic"><use href="#i-star"/></svg>
          <span id="star-count">Star</span>
        </a>
        <a class="ghost-pill nav-downloads" href="${RELEASES}" target="_blank" rel="noopener" aria-label="Total downloads from GitHub releases">
          <svg class="ic dl-ic"><use href="#i-download"/></svg>
          <span id="dl-count-nav">Downloads</span>
        </a>
        <button class="menu-btn" id="menu-btn" aria-label="Open menu" aria-expanded="false">
          <svg class="ic icon-menu"><use href="#i-menu"/></svg>
          <svg class="ic icon-close"><use href="#i-close"/></svg>
        </button>
      </div>
    </div>

    <div class="mobile-menu" id="mobile-menu" hidden>
      <a href="#features">Features</a>
      <a href="#pricing">Pricing</a>
      <a href="#how">How it works</a>
      <a href="#download">Download</a>
      <a href="#faq">FAQ</a>
      <a class="mobile-dl-card" href="${RELEASES}" target="_blank" rel="noopener">
        <span class="mobile-dl-icon"><svg class="ic dl-ic"><use href="#i-download"/></svg></span>
        <span class="mobile-dl-text">
          <span class="mobile-dl-eyebrow">Latest release</span>
          <span class="mobile-dl-count"><span id="dl-count-mobile">—</span> Downloads</span>
        </span>
        <span class="mobile-dl-go" aria-hidden="true"><svg class="ic"><use href="#i-arrow"/></svg></span>
      </a>
      <a href="${GH}" target="_blank" rel="noopener">GitHub</a>
    </div>
  </header>

  <main id="main">
    <section class="hero">
      <div class="hero-inner">
        <div class="hero-text">
          <span class="status-tag"><span class="pulse-dot"></span> Open source · BYOK or Managed Pro</span>
          <h1>The invisible AI interview copilot</h1>
          <p class="hero-sub">
            Stealth overlay that Zoom, Meet, Teams, Discord, and OBS cannot see on Windows and macOS.
            Ask by voice or screenshot. Run free on your own OpenAI or Gemini keys — or subscribe to
            OpenCluely Pro for Managed AI.
          </p>
          <div class="hero-actions">
            <a href="#download" class="btn btn-solid">
              <svg class="ic"><use href="#i-download"/></svg>
              <span id="hero-dl-label">Download</span>
            </a>
            <a href="#pricing" class="btn btn-line">
              <svg class="ic"><use href="#i-bolt"/></svg>
              See plans
            </a>
          </div>
          <ul class="trust-row">
            <li><svg class="ic"><use href="#i-eye-off"/></svg> Invisible on Win &amp; macOS</li>
            <li><svg class="ic"><use href="#i-bolt"/></svg> BYOK · OpenAI &amp; Gemini</li>
            <li><svg class="ic"><use href="#i-star"/></svg> Pro Managed AI · ₹499 / 30d</li>
            <li><svg class="ic"><use href="#i-shield"/></svg> No telemetry · Apache-2.0</li>
          </ul>
        </div>

        <div class="hero-stage">
          <div class="tilt" id="tilt">
            <div class="cmd-bar" role="img" aria-label="OpenCluely floating command bar">
              <span class="cmd-item"><svg class="ic"><use href="#i-camera"/></svg><kbd>Cmd Shift S</kbd></span>
              <span class="cmd-sep"></span>
              <span class="cmd-item recording"><svg class="ic"><use href="#i-mic"/></svg></span>
              <span class="cmd-sep"></span>
              <span class="cmd-item"><svg class="ic"><use href="#i-brain"/></svg><b>DSA</b></span>
              <span class="cmd-sep"></span>
              <span class="cmd-item"><svg class="ic"><use href="#i-cpu"/></svg><b>C++</b></span>
              <span class="cmd-sep"></span>
              <span class="status-dot"></span>
            </div>
            <div class="answer-win" aria-hidden="true">
              <div class="answer-head">
                <span class="answer-title">
                  <svg class="ic" viewBox="0 0 64 64"><circle cx="32" cy="32" r="17" fill="none" stroke="currentColor" stroke-width="6"/><circle cx="32" cy="32" r="6" fill="currentColor"/></svg> OpenCluely
                </span>
                <span class="win-dots"><i></i><i></i><i></i></span>
              </div>
              <div class="answer-body">
                <p class="ask">"Find the duplicate number in an array of n plus one integers."</p>
                <p class="muted">Floyd's cycle detection runs in O(n) time and O(1) space.</p>
                <pre class="code"><code id="type-code"></code><span class="caret"></span></pre>
              </div>
            </div>
          </div>
          <div class="stage-note">Overlay stays on your display — excluded from capture on Windows and macOS.</div>
        </div>
      </div>
    </section>

    <section class="strip" aria-label="Stays hidden on these apps">
      <span class="strip-label">Stays hidden on</span>
      <div class="marquee">
        <div class="marquee-track">
          <span class="logo-item"><svg class="ic"><use href="#b-zoom"/></svg> Zoom</span>
          <span class="logo-item"><svg class="ic"><use href="#b-meet"/></svg> Google Meet</span>
          <span class="logo-item"><svg class="ic"><use href="#b-teams"/></svg> Microsoft Teams</span>
          <span class="logo-item"><svg class="ic"><use href="#b-discord"/></svg> Discord</span>
          <span class="logo-item"><svg class="ic"><use href="#b-obs"/></svg> OBS</span>
          <span class="logo-item"><svg class="ic"><use href="#b-zoom"/></svg> Zoom</span>
          <span class="logo-item"><svg class="ic"><use href="#b-meet"/></svg> Google Meet</span>
          <span class="logo-item"><svg class="ic"><use href="#b-teams"/></svg> Microsoft Teams</span>
          <span class="logo-item"><svg class="ic"><use href="#b-discord"/></svg> Discord</span>
          <span class="logo-item"><svg class="ic"><use href="#b-obs"/></svg> OBS</span>
          <span class="logo-item" aria-hidden="true"><svg class="ic"><use href="#b-zoom"/></svg> Zoom</span>
          <span class="logo-item" aria-hidden="true"><svg class="ic"><use href="#b-meet"/></svg> Google Meet</span>
          <span class="logo-item" aria-hidden="true"><svg class="ic"><use href="#b-teams"/></svg> Microsoft Teams</span>
          <span class="logo-item" aria-hidden="true"><svg class="ic"><use href="#b-discord"/></svg> Discord</span>
          <span class="logo-item" aria-hidden="true"><svg class="ic"><use href="#b-obs"/></svg> OBS</span>
          <span class="logo-item" aria-hidden="true"><svg class="ic"><use href="#b-zoom"/></svg> Zoom</span>
          <span class="logo-item" aria-hidden="true"><svg class="ic"><use href="#b-meet"/></svg> Google Meet</span>
          <span class="logo-item" aria-hidden="true"><svg class="ic"><use href="#b-teams"/></svg> Microsoft Teams</span>
          <span class="logo-item" aria-hidden="true"><svg class="ic"><use href="#b-discord"/></svg> Discord</span>
          <span class="logo-item" aria-hidden="true"><svg class="ic"><use href="#b-obs"/></svg> OBS</span>
        </div>
      </div>
    </section>

    <section id="features" class="section bordered">
      <div class="container">
        <h2 class="section-title">Built for the interview, not the dashboard</h2>
        <p class="section-sub">Stealth UI, fast answers, and two ways to power the AI — your keys or ours.</p>
        <div class="grid-3">
          <article class="card">
            <span class="card-ic"><svg class="ic"><use href="#i-eye-off"/></svg></span>
            <h3>Invisible overlay</h3>
            <p>Excluded from Zoom, Meet, Teams, Discord, and OBS on Windows and macOS. Auto-hide when a share starts.</p>
          </article>
          <article class="card">
            <span class="card-ic"><svg class="ic"><use href="#i-bolt"/></svg></span>
            <h3>BYOK or Managed</h3>
            <p>Paste your OpenAI or Gemini key and go. Or log in for OpenCluely Pro Managed AI — BYOK stays as fallback.</p>
          </article>
          <article class="card">
            <span class="card-ic"><svg class="ic"><use href="#i-mic"/></svg></span>
            <h3>Voice that fits the question</h3>
            <p>Local Whisper, Azure BYOK, or Managed cloud speech. Natural pauses keep one spoken question together.</p>
          </article>
          <article class="card">
            <span class="card-ic"><svg class="ic"><use href="#i-camera"/></svg></span>
            <h3>Screenshot vision</h3>
            <p>Capture the problem and send it straight to the model. No OCR detour in the middle.</p>
          </article>
          <article class="card">
            <span class="card-ic"><svg class="ic"><use href="#i-stream"/></svg></span>
            <h3>Streamed answers</h3>
            <p>Replies appear word by word in the floating answer window and chat, with code highlighting.</p>
          </article>
          <article class="card">
            <span class="card-ic"><svg class="ic"><use href="#i-memory"/></svg></span>
            <h3>Session memory</h3>
            <p>Follow-ups keep context across the interview — DSA skills, languages, and your profile notes.</p>
          </article>
        </div>
      </div>
    </section>

    <section id="pricing" class="section bordered">
      <div class="container">
        <h2 class="section-title">Free BYOK. Optional Pro.</h2>
        <p class="section-sub">Same stealth app either way. Pay only if you want Managed AI hosted for you.</p>
        <div class="plans">
          <article class="plan">
            <p class="plan-eyebrow">Always available</p>
            <h3>Free · BYOK</h3>
            <p class="plan-price">₹0 <span>for the app</span></p>
            <p class="plan-lead">Download OpenCluely and bring your own keys. No account required.</p>
            <ul class="plan-list">
              <li>Full stealth overlay and screenshots</li>
              <li>OpenAI and Gemini keys in Settings</li>
              <li>Local Whisper or your Azure Speech key</li>
              <li>You pay only your provider usage</li>
            </ul>
            <a class="btn btn-line plan-cta" href="#download">Download free</a>
          </article>
          <article class="plan plan-featured">
            <p class="plan-eyebrow">Subscription</p>
            <h3>OpenCluely Pro</h3>
            <p class="plan-price">₹499 <span>/ 30 days</span></p>
            <p class="plan-lead">Sign in, subscribe in the app, and use Managed AI without your own LLM key.</p>
            <ul class="plan-list">
              <li>Managed AI answers via OpenCluely API</li>
              <li>Managed cloud speech when configured</li>
              <li>Soft monthly managed request allowance</li>
              <li>BYOK still works as fallback</li>
            </ul>
            <a class="btn btn-solid plan-cta" href="#download">Get the app · subscribe inside</a>
          </article>
        </div>
        <p class="plans-note">Checkout runs in the desktop app after Clerk login (Razorpay). Complimentary access may be granted for allowlisted emails.</p>
      </div>
    </section>

    <section id="how" class="section bordered">
      <div class="container">
        <h2 class="section-title">Three steps, then you forget it is there</h2>
        <p class="section-sub">Set it up once — BYOK keys or Pro login — and keep the overlay in the corner.</p>
        <div class="steps">
          <div class="step">
            <span class="step-n">01</span>
            <h3>Ask</h3>
            <p>Speak the question or press the screenshot shortcut. The mic listens for natural pauses on its own.</p>
          </div>
          <div class="step">
            <span class="step-n">02</span>
            <h3>Reason</h3>
            <p>Your BYOK model or Managed AI reads audio or image with full conversation context.</p>
          </div>
          <div class="step">
            <span class="step-n">03</span>
            <h3>Answer</h3>
            <p>The response streams into the overlay in real time, with clean code blocks and syntax highlighting.</p>
          </div>
        </div>
      </div>
    </section>

    <section id="download" class="section bordered">
      <div class="container">
        <h2 class="section-title">Download the latest release</h2>
        <p class="section-sub">Pre-built installers for Windows, macOS (unsigned DMG), and Linux. Always the newest GitHub release.</p>

        <div id="dl-recommend" class="dl-recommend hidden"></div>
        <div id="dl-loading" class="dl-loading">
          <span class="spinner"></span>
          <span>Fetching the latest release from GitHub</span>
        </div>
        <div id="dl-error" class="dl-error hidden">
          We could not reach GitHub right now.
          <a class="ulink" href="${RELEASES}" target="_blank" rel="noopener">Open the releases page</a>
        </div>
        <div id="dl-version" class="dl-version hidden"></div>
        <div id="dl-grid" class="dl-grid hidden"></div>
        <div id="dl-foot" class="dl-foot hidden">
          <a class="btn btn-line" href="${GH}/releases" target="_blank" rel="noopener">All releases</a>
          <span class="dl-foot-note"><svg class="ic"><use href="#i-shield"/></svg> Every build ships with SHA-256 checksums</span>
        </div>
      </div>
    </section>

    <section id="demo" class="section bordered">
      <div class="container">
        <h2 class="section-title">See it stay hidden</h2>
        <p class="section-sub">A short capture of the overlay running live during a screen share.</p>
        <div class="video-frame">
          <video controls muted loop playsinline preload="none" poster="og-image.png">
            <source src="https://github.com/user-attachments/assets/896a7140-1e85-405d-bfbe-e05c9f3a816b" type="video/mp4" />
            Your browser does not support the video tag.
          </video>
        </div>
      </div>
    </section>

    <section id="faq" class="section bordered">
      <div class="container narrow">
        <h2 class="section-title">Questions, answered</h2>
        <p class="section-sub">Subscription, BYOK, platforms, and how invisibility really works.</p>
        <div class="faq">
${faqHtml()}
        </div>
      </div>
    </section>

    <section id="install" class="section bordered">
      <div class="container narrow">
        <h2 class="section-title">Prefer to build it yourself?</h2>
        <p class="section-sub">Three commands and the setup script handles the rest.</p>
        <ol class="install-list">
          <li>
            <span class="num">1</span>
            <div>
              <h3>Clone the repository</h3>
              <pre class="term"><code>git clone ${GH}.git
cd interview-helper</code></pre>
            </div>
          </li>
          <li>
            <span class="num">2</span>
            <div>
              <h3>Run the setup script</h3>
              <pre class="term"><code>./setup.sh</code></pre>
              <p class="hint">Installs dependencies, creates your .env, sets up local Whisper, and launches the app.</p>
            </div>
          </li>
          <li>
            <span class="num">3</span>
            <div>
              <h3>Choose BYOK or Pro</h3>
              <p class="hint">Add OpenAI or Gemini keys in Settings for BYOK, or sign in and subscribe for Managed AI. Voice is optional.</p>
            </div>
          </li>
        </ol>
      </div>
    </section>
  </main>

  <footer class="footer">
    <div class="footer-inner">
      <div class="footer-top">
        <a href="#" class="brand">
          <span class="brand-mark">
            <svg viewBox="0 0 64 64" width="20" height="20" aria-hidden="true"><circle cx="32" cy="32" r="17" fill="none" stroke="currentColor" stroke-width="6"/><circle cx="32" cy="32" r="6" fill="currentColor"/></svg>
          </span>
          OpenCluely
        </a>
        <nav class="footer-links" aria-label="Footer">
          <a href="#features">Features</a>
          <a href="#pricing">Pricing</a>
          <a href="#download">Download</a>
          <a href="#faq">FAQ</a>
          <a href="${GH}" target="_blank" rel="noopener">GitHub</a>
          <a href="${KODRISE}" target="_blank" rel="noopener">Kodrise Tech</a>
        </nav>
      </div>
      <p class="footer-note">
        Built for practice and authorized use. No product telemetry. BYOK keeps keys on your machine;
        Managed AI uses the OpenCluely API while you are entitled. Follow the rules of any interview you take.
      </p>
      <div class="footer-bottom">
        <span>Apache-2.0. Copyright 2026 OpenCluely.</span>
        <span>Made by <a class="ulink" href="${KODRISE}" target="_blank" rel="noopener">Kodrise Tech</a></span>
      </div>
    </div>
  </footer>

  <script src="script.js" defer></script>
</body>
</html>
`;

fs.writeFileSync(path.join(root, 'index.html'), html);
console.log('Wrote webapp/index.html', html.length, 'bytes');
