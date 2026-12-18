const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const source = name => fs.readFileSync(path.join(__dirname, '../extension', name), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
};

function contentHarness(url, api = async () => ({ status: 404, ok: false }), native = async () => ({
  ok: true, result: { worktrees: [] },
})) {
  const panelId = 'orca-sessions-panel';
  const listeners = {};
  let observer, poll;
  const requests = [];
  class Element {
    constructor(tag) {
      this.tag = tag; this.children = []; this.events = {}; this.attributes = {};
      this.classList = { toggle() {}, contains() { return false; } };
    }
    append(...children) { this.children.push(...children); }
    replaceChildren() { this.children = []; }
    setAttribute(k, v) { this.attributes[k] = v; }
    addEventListener(k, fn) { this.events[k] = fn; }
    remove() { body.children = body.children.filter(c => c !== this); }
  }
  const body = new Element('body');
  const getPanel = () => body.children.find(c => c.attributes.id === panelId);
  const window = { addEventListener(k, fn) { listeners[k] = fn; } };
  const ctx = vm.createContext({
    window, URL, AbortController, setTimeout, clearTimeout, location: new URL(url),
    document: {
      body, getElementById: getPanel, createElement: tag => new Element(tag),
      addEventListener(k, fn) { listeners[k] = fn; },
    },
    localStorage: { getItem() {}, setItem() {} },
    chrome: { runtime: { sendMessage(msg, done) {
      requests.push(JSON.parse(JSON.stringify(msg)));
      Promise.resolve(native(msg)).then(done);
    } } },
    fetch: api, alert() {},
    MutationObserver: class { constructor(fn) { observer = fn; } observe() {} },
    setInterval(fn) { poll = fn; },
  });
  vm.runInContext(source('content.js'), ctx);
  return {
    requests,
    navigate(url) { ctx.location = new URL(url); observer(); },
    poll() { poll(); },
    panel: getPanel,
  };
}

const response = data => ({ status: 200, ok: true, json: async () => data });
const missing = { status: 404, ok: false };
const root = 'https://gitlab.example.com/group/repo/-/';
const mr = (branch, source = 1, target = 1) => ({
  source_branch: branch, source_project_id: source, target_project_id: target
});
const sessions = (project, ref) => ({ cmd: 'sessions', project, ref });

test('resolves slash branches and file paths through GitLab; never local prefixes', async () => {
  const h = contentHarness(root + 'blob/feature/login/api/src/index.js', async url =>
    url.endsWith('/branches/feature%2Flogin%2Fapi') ? response({ name: 'feature/login/api' }) : missing);
  await flush();
  assert.deepEqual(h.requests, [sessions('gitlab.example.com/group/repo', 'feature/login/api')]);
});

test('exact merge request branch scopes lookup to fork source project', async () => {
  const h = contentHarness(root + 'merge_requests/42', async url =>
    url.endsWith('/merge_requests/42') ? response(mr('feature/login', 2, 1)) :
      url === '/api/v4/projects/2' ? response({ path_with_namespace: 'fork/repo' }) : missing);
  await flush();
  assert.deepEqual(h.requests, [sessions('gitlab.example.com/fork/repo', 'feature/login')]);
});

test('tag, missing branch and deleted MR source fail closed', async () => {
  const tag = contentHarness(root + 'tree/release/v1/docs', async url =>
    url.endsWith('/tags/release%2Fv1') ? response({ name: 'release/v1' }) : missing);
  const absent = contentHarness(root + 'tree/no-such-branch');
  const deleted = contentHarness(root + 'merge_requests/1', async () => response(mr('feature', null, 1)));
  await flush();
  for (const h of [tag, absent, deleted]) {
    assert.deepEqual(h.requests, []);
    assert.equal(h.panel(), undefined);
  }
});

test('explicit heads and encoded slash branch', async () => {
  const h = contentHarness(root + 'tree/feature%2Flogin?ref_type=heads', async url =>
    url.endsWith('/branches/feature%2Flogin') ? response({ name: 'feature/login' }) : missing);
  await flush();
  assert.deepEqual(h.requests, [sessions('gitlab.example.com/group/repo', 'feature/login')]);
});

test('slow native response cannot overwrite a new page or resurrect a removed panel', async () => {
  const a = deferred();
  const b = deferred();
  const h = contentHarness(root + 'merge_requests/1', async url =>
    response(mr(url.endsWith('/1') ? 'a' : 'b')), msg => msg.ref === 'a' ? a.promise : b.promise);
  await flush();
  h.navigate(root + 'merge_requests/2');
  await flush();
  b.resolve({ ok: true, result: { worktrees: [] } });
  await flush();
  const panelB = h.panel();
  assert.ok(panelB);
  const textBefore = JSON.stringify(panelB);
  a.resolve({ ok: false, error: 'stale A' });
  await flush();
  assert.equal(JSON.stringify(h.panel()), textBefore);

  const c = deferred();
  const h2 = contentHarness(root + 'merge_requests/3', async () => response(mr('c')), () => c.promise);
  await flush();
  h2.navigate('https://gitlab.example.com/group/repo');
  c.resolve({ ok: true, result: { worktrees: [] } });
  await flush();
  assert.equal(h2.panel(), undefined);
});

test('slow MR resolution cannot send requests after navigation; poll is single-flight', async () => {
  const a = deferred();
  const h = contentHarness(root + 'merge_requests/1', async url =>
    url.endsWith('/1') ? a.promise : response(mr('b')));
  h.poll();
  h.navigate(root + 'merge_requests/2');
  await flush();
  a.resolve(response(mr('a')));
  await flush();
  assert.deepEqual(h.requests, [sessions('gitlab.example.com/group/repo', 'b')]);
});

function backgroundHarness(native = async () => ({
  ok: true, result: { worktrees: [{ id: 'w1', sessions: [{ terminal: 't1' }] }] },
})) {
  let listener, removed;
  const revocations = [];
  const calls = [];
  const noopEvent = { addListener() {} };
  const ctx = vm.createContext({
    URL, chrome: {
      runtime: {
        id: 'extension', getURL: name => 'chrome-extension://extension/' + name,
        onMessage: { addListener(fn) { listener = fn; } },
        onInstalled: noopEvent, onStartup: noopEvent,
        sendNativeMessage(host, msg, done) {
          calls.push(JSON.parse(JSON.stringify(msg)));
          Promise.resolve(native(msg)).then(done);
        },
      },
      permissions: {
        contains: async ({ origins }) => origins[0] === 'https://gitlab.example.com/*',
        onAdded: noopEvent, onRemoved: { addListener(fn) { revocations.push(fn); } },
        getAll: async () => ({ origins: [] }),
      },
      scripting: { getRegisteredContentScripts: async () => [] },
      tabs: { onRemoved: { addListener(fn) { removed = fn; } } },
      action: { onClicked: noopEvent },
    },
  });
  vm.runInContext(source('background.js'), ctx);
  return {
    calls, remove: tab => removed(tab), revoke: () => revocations.forEach(fn => fn()),
    send: (msg, sender) => new Promise(resolve => listener(msg, sender, resolve)),
  };
}

const sender = {
  id: 'extension', tab: { id: 1 }, frameId: 0, documentId: 'document-1',
  url: root + 'tree/main', origin: 'https://gitlab.example.com',
};
const lookup = sessions('gitlab.example.com/group/repo', 'main');

test('only allowlisted commands from approved senders cross native boundary', async () => {
  const h = backgroundHarness();
  for (const [msg, from] of [
    [{ cmd: 'sessions', project: lookup.project, ref: '' }, sender],
    [{ cmd: 'unknown' }, sender],
    [{ ...lookup, extra: true }, sender],
    [lookup, { ...sender, id: 'other-extension' }],
    [lookup, { ...sender, frameId: 1 }],
    [lookup, { ...sender, url: 'https://unapproved.example/group/repo/-/tree/main', origin: 'https://unapproved.example' }],
    [{ ...lookup, project: 'gitlab.example.com/other/repo' }, sender],
    [{ cmd: 'ping' }, sender],
  ]) assert.equal((await h.send(msg, from)).ok, false);
  assert.deepEqual(h.calls, []);
  const options = { id: 'extension', url: 'chrome-extension://extension/options.html' };
  assert.equal((await h.send({ cmd: 'ping' }, options)).ok, true);
});

test('actions require previously returned IDs, same tab/document/URL, and scoped native parameters', async () => {
  const h = backgroundHarness();
  const open = { cmd: 'openWorktree', worktree: 'w1' };
  assert.equal((await h.send(open, sender)).ok, false);
  assert.equal((await h.send(lookup, sender)).ok, true);
  for (const [msg, from] of [
    [{ ...open, worktree: 'w2' }, sender],
    [{ cmd: 'focusTerminal', terminal: '--help' }, sender],
    [{ cmd: 'focusTerminal', terminal: 'other' }, sender],
    [open, { ...sender, tab: { id: 2 } }],
    [open, { ...sender, documentId: 'document-2' }],
    [open, { ...sender, url: root + 'tree/other' }],
    [{ ...open, project: 'untrusted' }, sender],
  ]) assert.equal((await h.send(msg, from)).ok, false);
  assert.equal((await h.send(open, sender)).ok, true);
  assert.deepEqual(h.calls.at(-1), { ...open, project: lookup.project, ref: lookup.ref });
  assert.equal((await h.send({ cmd: 'focusTerminal', terminal: 't1' }, sender)).ok, true);
  h.remove(1);
  assert.equal((await h.send(open, sender)).ok, false);
});

test('out-of-order lookup completion cannot restore stale action IDs', async () => {
  const slow = deferred();
  const h = backgroundHarness(msg => msg.cmd === 'sessions' && msg.ref === 'main'
    ? slow.promise : { ok: true, result: { worktrees: [{ id: 'w2', sessions: [] }] } });
  const a = h.send(lookup, sender);
  await flush();
  const next = { ...sender, url: root + 'tree/other' };
  await h.send({ ...lookup, ref: 'other' }, next);
  slow.resolve({ ok: true, result: { worktrees: [{ id: 'w1', sessions: [] }] } });
  await a;
  assert.equal((await h.send({ cmd: 'openWorktree', worktree: 'w1' }, next)).ok, false);
  assert.equal((await h.send({ cmd: 'openWorktree', worktree: 'w2' }, next)).ok, true);
  h.revoke();
  assert.equal((await h.send({ cmd: 'openWorktree', worktree: 'w2' }, next)).ok, false);
});

test('query-only navigation resolves a different pipeline ref', async () => {
  const h = contentHarness(root + 'pipelines?ref=main', async url =>
    url.includes('/branches/') ? response({ name: decodeURIComponent(url.split('/').at(-1)) }) : missing);
  await flush();
  h.navigate(root + 'pipelines?ref=feature%2Flogin');
  await flush();
  assert.deepEqual(h.requests, [
    sessions('gitlab.example.com/group/repo', 'main'),
    sessions('gitlab.example.com/group/repo', 'feature/login'),
  ]);
});

test('synthetic or stale-page clicks do not send native actions; trusted actions are single-flight', async () => {
  const action = deferred();
  const h = contentHarness(root + 'merge_requests/1', async () => response(mr('main')), msg =>
    msg.cmd === 'sessions' ? { ok: true, result: { worktrees: [
      { id: 'w1', branch: 'main', sessions: [{ terminal: 't1', title: 'Terminal' }] },
    ] } } : action.promise);
  await flush();
  const sessionButton = h.panel().children[1].children.find(c => c.className === 'osp-session');
  assert.equal(sessionButton.tag, 'button');
  const click = isTrusted => sessionButton.events.click({ currentTarget: sessionButton, isTrusted });
  await click(false);
  assert.equal(h.requests.length, 1);
  const first = click(true);
  await click(true);
  assert.deepEqual(h.requests.slice(1), [{ cmd: 'focusTerminal', terminal: 't1' }]);
  action.resolve({ ok: true });
  await first;
  h.navigate('https://gitlab.example.com/group/repo');
  await click(true);
  assert.equal(h.requests.length, 2);
});

test('encoded ref cannot fall back to a different branch via the file path', async () => {
  const h = contentHarness(root + 'blob/feature%2Flogin/src/index.js', async url =>
    url.endsWith('/branches/feature%2Flogin%2Fsrc%2Findex.js')
      ? response({ name: 'feature/login/src/index.js' }) : missing);
  await flush();
  assert.deepEqual(h.requests, []);
});

test('GitLab API permission errors produce an error, never a native lookup', async () => {
  const h = contentHarness(root + 'tree/main', async () => ({ status: 403, ok: false }));
  await flush();
  assert.deepEqual(h.requests, []);
  assert.ok(h.panel());
  assert.match(JSON.stringify(h.panel()), /GitLab API 403/);
});
