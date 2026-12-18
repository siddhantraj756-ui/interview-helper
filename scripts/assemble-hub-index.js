const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const indexPath = path.join(root, 'index.html');
const settingsMarkup = fs.readFileSync(path.join(root, 'src/ui/settings-panel-markup.html'), 'utf8');

// Pull conversation markup from chat.html body (container + dialog only)
const chatHtml = fs.readFileSync(path.join(root, 'chat.html'), 'utf8');
const chatMatch = chatHtml.match(/<div class="chat-container"[\s\S]*?<\/dialog>/);
if (!chatMatch) {
  throw new Error('Could not extract chat container from chat.html');
}
const chatBody = chatMatch[0];

const existing = fs.readFileSync(indexPath, 'utf8');
const styleMatch = existing.match(/<style>[\s\S]*?<\/style>/);
const existingStyle = styleMatch ? styleMatch[0] : '<style></style>';

const hubExtraCss = `
      #hubRoot {
        display: flex;
        flex-direction: column;
        align-items: stretch;
        width: fit-content;
        height: fit-content;
        background: transparent;
        position: relative;
      }
      .hub-panel {
        display: none;
        flex-direction: column;
        width: 840px;
        height: 480px;
        margin-top: 8px;
        -webkit-app-region: no-drag;
      }
      .hub-panel.is-open {
        display: flex;
      }
      .hub-panel[data-tab="settings"] {
        width: 720px;
        height: 560px;
      }
      .hub-tab-panels {
        flex: 1;
        min-height: 0;
        position: relative;
      }
      .hub-tab-panel {
        display: none;
        width: 100%;
        height: 100%;
        min-height: 0;
      }
      .hub-tab-panel.is-active {
        display: flex;
        flex-direction: column;
      }
      .hub-tab-panel#hub-panel-settings.is-active {
        display: block;
        overflow: hidden;
      }
      .command-item.is-active-hub {
        background: rgba(255, 255, 255, 0.14);
        color: #fff;
      }
`;

const styleBlock = existingStyle.replace('</style>', `${hubExtraCss}\n    </style>`);

const html = `<!DOCTYPE html>
<html>
  <head>
    <meta charset="UTF-8" />
    <title>OpenCluely</title>
    <link href="./dist/output.css" rel="stylesheet" />
    <link href="./src/styles/common.css" rel="stylesheet" />
    <link href="./src/styles/conversation-panel.css" rel="stylesheet" />
    <link href="./src/styles/settings-panel.css" rel="stylesheet" />
    <link rel="stylesheet" href="./node_modules/prismjs/themes/prism-tomorrow.min.css" />
    ${styleBlock}
  </head>
  <body>
    <div id="hubRoot">
      <div class="command-tab">
        <div class="command-item">
          <i class="fas fa-camera"></i>
          <span>⌘⇧S</span>
        </div>
        <div class="command-separator"></div>
        <div class="command-item" id="skillIndicator">
          <i class="fas fa-brain"></i>
          <span>DSA</span>
        </div>
        <div class="command-separator"></div>
        <div class="command-item" id="languageSelector">
          <i class="fas fa-code"></i>
          <select id="codingLanguage">
            <option value="cpp">C++</option>
            <option value="c">C</option>
            <option value="python">Python</option>
            <option value="java">Java</option>
            <option value="javascript">JavaScript</option>
            <option value="typescript">TypeScript</option>
          </select>
        </div>
        <div class="command-separator"></div>
        <div class="command-item" id="hubChatButton" aria-label="Conversation" role="button">
          <i class="fas fa-comments"></i>
          <span>Chat</span>
        </div>
        <div class="command-separator"></div>
        <div class="command-item" id="hubSettingsButton" aria-label="Settings" role="button">
          <i class="fas fa-cog"></i>
          <span>Settings</span>
        </div>
        <div class="command-separator"></div>
        <div class="command-item" id="hubCollapseButton" aria-label="Collapse panel" role="button" style="display:none;">
          <i class="fas fa-chevron-up"></i>
        </div>
        <div class="command-separator" id="hubCollapseSep" style="display:none;"></div>
        <div class="command-item" id="infoButton" aria-label="Shortcuts" role="button">
          <i class="fas fa-circle-info"></i>
        </div>
        <div class="command-separator"></div>
        <div class="status-dot non-interactive" id="statusDot"></div>
      </div>

      <div id="hubPanel" class="hub-panel" data-tab="conversation" aria-hidden="true">
        <div class="hub-tab-panels">
          <div id="hub-panel-conversation" class="hub-tab-panel is-active">
${chatBody}
          </div>
          <div id="hub-panel-settings" class="hub-tab-panel">
${settingsMarkup}
          </div>
        </div>
      </div>

      <div id="shortcutsPopover" class="shortcuts-popover">
        <div class="shortcuts-title">
          <i class="fas fa-bolt"></i> Global Shortcuts
        </div>
        <table class="shortcuts-table">
          <thead>
            <tr>
              <th style="width: 45%">Shortcut</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <span class="kbd">Ctrl/Cmd</span>
                + <span class="kbd">Shift</span>
                + <span class="kbd">S</span>
              </td>
              <td>Capture screenshot and analyze</td>
            </tr>
            <tr>
              <td>
                <span class="kbd">Ctrl/Cmd</span>
                + <span class="kbd">Shift</span>
                + <span class="kbd">V</span>
              </td>
              <td>Hide or show the hub</td>
            </tr>
            <tr>
              <td>
                <span class="kbd">Ctrl/Cmd</span>
                + <span class="kbd">Shift</span>
                + <span class="kbd">I</span>
                <span style="opacity:.7; margin:0 4px;">or</span>
                <span class="kbd">Alt</span>
                + <span class="kbd">A</span>
              </td>
              <td>Toggle interaction (click-through)</td>
            </tr>
            <tr>
              <td>
                <span class="kbd">Ctrl/Cmd</span>
                + <span class="kbd">Shift</span>
                + <span class="kbd">C</span>
              </td>
              <td>Open Conversation panel</td>
            </tr>
            <tr>
              <td>
                <span class="kbd">Ctrl/Cmd</span>
                + <span class="kbd">Shift</span>
                + <span class="kbd">M</span>
              </td>
              <td>Toggle DSA / Interview</td>
            </tr>
            <tr>
              <td>
                <span class="kbd">Alt</span>
                + <span class="kbd">R</span>
              </td>
              <td>Toggle listening (opens Conversation)</td>
            </tr>
            <tr>
              <td>
                <span class="kbd">Ctrl/Cmd</span>
                + <span class="kbd">,</span>
              </td>
              <td>Open Settings panel</td>
            </tr>
          </tbody>
        </table>
        <div class="shortcuts-footer">
          <span>Tip: Use the bar buttons for Chat and Settings — shortcuts are optional.</span>
          <a href="https://www.kodrise.com/" target="_blank" rel="noreferrer noopener">Made by Kodrise Tech</a>
        </div>
      </div>
    </div>

    <script src="lib/markdown.js"></script>
    <script src="lib/mathrender.js"></script>
    <script src="./node_modules/prismjs/prism.min.js"></script>
    <script src="./node_modules/prismjs/plugins/autoloader/prism-autoloader.min.js"></script>
    <script>
      try {
        if (window.Prism && Prism.plugins && Prism.plugins.autoloader) {
          Prism.plugins.autoloader.languages_path = './node_modules/prismjs/components/';
        }
      } catch (_) {}
    </script>
    <script src="./src/ui/custom-select.js"></script>
    <script src="./src/ui/conversation-panel.js"></script>
    <script src="./src/ui/settings-window.js"></script>
    <script src="./src/ui/main-window.js"></script>
  </body>
</html>
`;

fs.writeFileSync(indexPath, html, 'utf8');
console.log('Wrote hub index.html', html.length);
