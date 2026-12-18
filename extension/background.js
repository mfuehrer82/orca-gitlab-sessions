const HOST = 'io.github.mfuehrer82.orca_sessions';
const SCRIPT_ID = 'orca-sessions-gitlab';
const ACTION_TTL = 90000;

// One authorization snapshot per top-level tab. No local session data is persisted.
const snapshots = new Map();
const fields = {
  ping: {},
  sessions: { project: 2048, ref: 1024 },
  focusTerminal: { terminal: 512 },
  openWorktree: { worktree: 512 },
};

function validMessage(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) ||
      typeof msg.cmd !== 'string' || !Object.hasOwn(fields, msg.cmd)) return false;
  const schema = fields[msg.cmd];
  if (Object.keys(msg).length !== Object.keys(schema).length + 1) return false;
  return Object.entries(schema).every(([key, limit]) => {
    const value = msg[key];
    return typeof value === 'string' && value.trim() && value.length <= limit &&
      !/[\x00-\x1f\x7f]/.test(value) &&
      (!(key === 'terminal' || key === 'worktree') || !value.startsWith('-'));
  });
}

function nativeMessage(msg) {
  return new Promise((resolve) => chrome.runtime.sendNativeMessage(HOST, msg, (resp) => {
    if (chrome.runtime.lastError) {
      resolve({ ok: false, error: chrome.runtime.lastError.message + ' – did you run install.sh?' });
      return;
    }
    resolve(resp || { ok: false, error: 'Native host not reachable' });
  }));
}

async function gitlabSender(sender) {
  if (sender.frameId !== 0 || !Number.isInteger(sender.tab?.id) || !sender.documentId) return null;
  let url;
  try { url = new URL(sender.url); } catch { return null; }
  if (!['https:', 'http:'].includes(url.protocol) ||
      (sender.origin && sender.origin !== url.origin)) return null;
  const route = url.pathname.match(/^\/(.+?)\/-\/(.+)$/);
  if (!route || !/^(?:merge_requests\/\d+(?:\/|$)|(?:tree|blob|commits|raw|blame|network|graphs|find_file|compare)\/.+|pipelines$)/.test(route[2])) return null;
  if (url.origin !== 'https://gitlab.com' &&
      !await chrome.permissions.contains({ origins: [`${url.protocol}//${url.hostname}/*`] })) return null;
  return { url, route };
}

async function relay(msg, sender) {
  if (sender.id !== chrome.runtime.id || !validMessage(msg)) {
    throw new Error('Invalid request');
  }
  if (msg.cmd === 'ping') {
    if (sender.url !== chrome.runtime.getURL('options.html')) throw new Error('Invalid sender');
    return nativeMessage(msg);
  }
  const context = await gitlabSender(sender);
  if (!context) throw new Error('Invalid GitLab sender');
  const { url, route } = context;
  const tab = sender.tab.id;
  const samePage = (s) => s && s.documentId === sender.documentId && s.url === url.href;

  if (msg.cmd === 'sessions') {
    const pageProject = `${url.host}/${decodeURIComponent(route[1])}`;
    // A fork merge request may legitimately resolve to a different project on
    // this same instance. Other routes must stay within their own project.
    const forkMR = /^merge_requests\/\d+(?:\/|$)/.test(route[2]);
    if (forkMR ? !msg.project.startsWith(url.host + '/') : msg.project !== pageProject) {
      throw new Error('Project does not match GitLab sender');
    }
    const previous = snapshots.get(tab);
    const pending = {
      documentId: sender.documentId, url: url.href,
      // Preserve current buttons during a poll of the same project/branch.
      allowed: samePage(previous) && previous.allowed?.project === msg.project &&
        previous.allowed?.ref === msg.ref ? previous.allowed : null,
    };
    snapshots.set(tab, pending);
    const response = await nativeMessage(msg);
    if (snapshots.get(tab) === pending) {
      pending.allowed = null;
      if (response.ok && Array.isArray(response.result?.worktrees)) {
        const worktrees = response.result.worktrees;
        pending.allowed = {
          project: msg.project, ref: msg.ref, expires: Date.now() + ACTION_TTL,
          worktrees: new Set(worktrees.map(w => w.id)),
          terminals: new Set(worktrees.flatMap(w => w.sessions.map(s => s.terminal)).filter(Boolean)),
        };
      }
    }
    return response;
  }

  const snapshot = snapshots.get(tab);
  const allowed = samePage(snapshot) && snapshot.allowed;
  const isTerminal = msg.cmd === 'focusTerminal';
  if (!allowed || allowed.expires <= Date.now() ||
      !(isTerminal ? allowed.terminals.has(msg.terminal) : allowed.worktrees.has(msg.worktree))) {
    throw new Error('Session is no longer authorized. Reload or refresh the panel.');
  }
  return nativeMessage({ ...msg, project: allowed.project, ref: allowed.ref });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  relay(msg, sender).then(sendResponse, error => sendResponse({ ok: false, error: error.message }));
  return true;
});
chrome.tabs.onRemoved.addListener(tab => snapshots.delete(tab));
chrome.permissions.onRemoved.addListener(() => snapshots.clear());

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
