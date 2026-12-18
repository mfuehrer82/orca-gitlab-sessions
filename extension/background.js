const HOST = 'io.github.mfuehrer82.orca_sessions';
const SCRIPT_ID = 'orca-sessions-gitlab';

// Relay content-script requests to the native host (which talks to the Orca CLI).
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  chrome.runtime.sendNativeMessage(HOST, msg, (resp) => {
    if (chrome.runtime.lastError) {
      sendResponse({ ok: false, error: chrome.runtime.lastError.message + ' – did you run install.sh?' });
      return;
    }
    sendResponse(resp);
  });
  return true;
});

// Self-hosted GitLab instances: inject the content script into every origin the user granted.
async function syncContentScripts() {
  const { origins = [] } = await chrome.permissions.getAll();
  const matches = origins.filter((o) => /^https?:\/\/[^*]+\/\*$/.test(o));
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });
  if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
  if (!matches.length) return;
  await chrome.scripting.registerContentScripts([{
    id: SCRIPT_ID, matches, js: ['content.js'], css: ['content.css'], runAt: 'document_idle', persistAcrossSessions: true,
  }]);
}

chrome.runtime.onInstalled.addListener(syncContentScripts);
chrome.runtime.onStartup.addListener(syncContentScripts);
chrome.permissions.onAdded.addListener(syncContentScripts);
chrome.permissions.onRemoved.addListener(syncContentScripts);
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
