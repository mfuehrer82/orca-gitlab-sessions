(() => {
  if (window.__orcaSessionsLoaded) return;
  window.__orcaSessionsLoaded = true;
  const PANEL_ID = 'orca-sessions-panel';
  const COLLAPSE_KEY = 'orcaSessionsCollapsed';

  function parseLocation(url) {
    const m = url.pathname.match(/^\/(.+?)\/-\/(.*)$/);
    if (!m) return null;
    const projectPath = decodeURIComponent(m[1]);
    const rest = m[2];
    const project = `${url.host}/${projectPath}`;
    const base = { project, projectPath, host: url.host };
    let r;
    if ((r = rest.match(/^merge_requests\/(\d+)(?:\/|$)/))) return { ...base, mr: r[1] };

    const refType = url.searchParams.get('ref_type');
    if (refType === 'tags') return null;
    if ((r = rest.match(/^(?:tree|blob|commits|raw|blame|network|graphs|find_file)\/(.+)$/))) {
      // Only non-encoded slashes can separate the ref from a file path.
      // Resolve candidates against GitLab, not against local Orca worktrees.
      const rawSegments = r[1].replace(/\/$/, '').split('/');
      if (rawSegments.length > 32) throw new Error('GitLab reference path is too deep');
      const segments = rawSegments.map(decodeURIComponent);
      const candidates = /%2f/i.test(rawSegments[0]) ? [segments[0]] :
        segments.map((_, i) => segments.slice(0, i + 1).join('/')).reverse();
      return { ...base, candidates, refType };
    }
    if ((r = rest.match(/^compare\/(.+?)\.{2,3}(.+)$/))) {
      return { ...base, candidates: [decodeURIComponent(r[2])], refType };
    }
    if (rest === 'pipelines' && url.searchParams.get('ref')) {
      return { ...base, candidates: [url.searchParams.get('ref')], refType };
    }
    return null;
  }

  async function gitlabAPI(path, signal, missingOK = false) {
    const res = await fetch('/api/v4/' + path,
      { credentials: 'same-origin', headers: { Accept: 'application/json' }, redirect: 'error', signal });
    if (missingOK && res.status === 404) return null;
    if (!res.ok) throw new Error(`GitLab API ${res.status}`);
    return res.json();
  }

  async function resolveTarget(loc, signal) {
    const base = `projects/${encodeURIComponent(loc.projectPath)}`;
    if (loc.mr) {
      const mr = await gitlabAPI(`${base}/merge_requests/${loc.mr}`, signal);
      if (!mr.source_branch || !Number.isInteger(mr.source_project_id) ||
          !Number.isInteger(mr.target_project_id)) return null;
      let project = loc.project;
      if (mr.source_project_id !== mr.target_project_id) {
        const source = await gitlabAPI(`projects/${mr.source_project_id}`, signal);
        if (!source.path_with_namespace) return null;
        project = `${loc.host}/${source.path_with_namespace}`;
      }
      return { project, ref: mr.source_branch };
    }

    for (const candidate of loc.candidates) {
      if (!candidate) continue;
      const encoded = encodeURIComponent(candidate);
      // Without an explicit heads discriminator, don't guess when a tag or
      // commit could be the selected ref. A longer tag also blocks prefix fallback.
      if (loc.refType !== 'heads') {
        if (/^[0-9a-f]{7,64}$/i.test(candidate)) return null;
        const tag = await gitlabAPI(`${base}/repository/tags/${encoded}`, signal, true);
        if (tag) return null;
      }
      const branch = await gitlabAPI(`${base}/repository/branches/${encoded}`, signal, true);
      if (branch) {
        if (branch.name !== candidate) return null;
        return { project: loc.project, ref: branch.name };
      }
    }
    return null;
  }

  const send = (msg) => new Promise((resolve, reject) => chrome.runtime.sendMessage(msg, (r) => {
    if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
    else resolve(r);
  }));

  function el(tag, attrs = {}, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v);
    }
    for (const c of children) if (c != null) e.append(c);
    return e;
  }

  function ago(ts) {
    if (!ts) return '';
    const s = Math.max(0, (Date.now() - ts) / 1000);
    if (s < 60) return 'now';
    if (s < 3600) return `${Math.round(s / 60)} min`;
    if (s < 86400) return `${Math.round(s / 3600)} h`;
    return `${Math.round(s / 86400)} d`;
  }

  function panel() {
    let p = document.getElementById(PANEL_ID);
    if (!p) {
      p = el('div', { id: PANEL_ID });
      document.body.append(p);
    }
    p.classList.toggle('collapsed', localStorage.getItem(COLLAPSE_KEY) === '1');
    return p;
  }

  function header(p, text) {
    return el('div', { class: 'osp-head', onclick: () => {
      const c = !p.classList.contains('collapsed');
      p.classList.toggle('collapsed', c);
      localStorage.setItem(COLLAPSE_KEY, c ? '1' : '0');
    } }, el('span', { class: 'osp-logo' }, '🐋'), el('span', {}, text));
  }

  async function act(msg, event, page, renderGeneration) {
    const btn = event.currentTarget;
    if (!event.isTrusted || btn.disabled || page !== location.href || renderGeneration !== renderedGeneration) return;
    btn.disabled = true;
    try {
      const r = await send(msg);
      if (!r?.ok) throw new Error(r?.error || 'No response');
    } catch (error) {
      alert('Orca: ' + error.message);
    } finally {
      btn.disabled = false;
    }
  }

  function render(ref, result, error, page, renderGeneration) {
    const p = panel();
    renderedGeneration = renderGeneration;
    p.replaceChildren();
    if (error) {
      p.append(header(p, 'Orca: error'), el('div', { class: 'osp-body osp-error' }, error));
      return;
    }
    const wts = result.worktrees;
    const count = wts.reduce((s, w) => s + w.sessions.length, 0);
    p.append(header(p, wts.length ? `Orca · ${count} Session${count === 1 ? '' : 's'}` : 'Orca · no workspace'));
    const body = el('div', { class: 'osp-body' });
    if (!wts.length) body.append(el('div', { class: 'osp-empty' }, `No Orca workspace for branch “${ref}”.`));
    for (const w of wts) {
      body.append(el('div', { class: 'osp-wt' },
        el('span', { class: 'osp-branch', title: w.path }, w.branch),
        el('button', { class: 'osp-btn', title: 'Open workspace in Orca',
          onclick: (e) => act({ cmd: 'openWorktree', worktree: w.id }, e, page, renderGeneration) }, 'Open')));
      if (!w.sessions.length) body.append(el('div', { class: 'osp-empty' }, 'No open sessions.'));
      for (const s of w.sessions) {
        const label = [s.agent, s.type === 'chat' ? 'Chat' : null].filter(Boolean).join(' · ') || 'Terminal';
        const msg = s.terminal ? { cmd: 'focusTerminal', terminal: s.terminal } : { cmd: 'openWorktree', worktree: w.id };
        body.append(el('button', { type: 'button', class: 'osp-session', title: s.message || s.title || '',
          onclick: (e) => act(msg, e, page, renderGeneration) },
          el('span', { class: 'osp-row' },
            el('span', { class: `osp-state osp-${s.state || 'none'}` }, s.state || '–'),
            el('span', { class: 'osp-agent' }, label),
            el('span', { class: 'osp-time' }, ago(s.updatedAt))),
          el('span', { class: 'osp-title' }, s.title || ''),
          s.message ? el('span', { class: 'osp-msg' }, s.message) : null));
      }
    }
    p.append(body);
  }

  let lastKey = null;
  let generation = 0;
  let renderedGeneration = 0;
  let renderedTarget = null;
  let pending = null;

  async function refresh(force = false) {
    const page = location.href;
    if (page === lastKey && (!force || pending)) return;
    const changed = page !== lastKey;
    lastKey = page;
    const current = ++generation;
    pending?.abort();
    pending = new AbortController();
    const controller = pending;
    const isCurrent = () => current === generation && page === location.href;
    // Do not leave an actionable workspace from the previous page visible.
    function clearPanel() {
      renderedGeneration = 0;
      renderedTarget = null;
      document.getElementById(PANEL_ID)?.remove();
    }
    if (changed) clearPanel();

    try {
      const loc = parseLocation(new URL(page));
      if (!loc) return;
      let target;
      const timeout = setTimeout(() => controller.abort(), 15000);
      try {
        target = await resolveTarget(loc, controller.signal);
      } finally {
        clearTimeout(timeout);
      }
      if (!isCurrent()) return;
      if (!target) {
        clearPanel();
        return;
      }
      const targetKey = JSON.stringify(target);
      if (renderedTarget !== targetKey) clearPanel();
      const r = await send({ cmd: 'sessions', ...target });
      if (!isCurrent()) return;
      if (!r?.ok) render(target.ref, null, r?.error || 'Native host not reachable', page, current);
      else {
        renderedTarget = targetKey;
        render(target.ref, r.result, null, page, current);
      }
    } catch (e) {
      if (isCurrent()) render(null, null, String(e.message || e), page, current);
    } finally {
      if (pending === controller) pending = null;
    }
  }

  refresh();
  // GitLab navigates partly client-side; also refresh periodically for live state.
  let lastUrl = location.href;
  function locationChanged() {
    if (location.href !== lastUrl) { lastUrl = location.href; refresh(); }
  }
  new MutationObserver(locationChanged).observe(document, { subtree: true, childList: true });
  window.addEventListener('popstate', locationChanged);
  window.addEventListener('hashchange', locationChanged);
  setInterval(() => { if (!document.hidden) refresh(true); }, 15000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(true); });
})();
