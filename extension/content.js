(() => {
  if (window.__orcaSessionsLoaded) return;
  window.__orcaSessionsLoaded = true;
  const PANEL_ID = 'orca-sessions-panel';
  const COLLAPSE_KEY = 'orcaSessionsCollapsed';

  function parseLocation() {
    const m = location.pathname.match(/^\/(.+?)\/-\/(.*)$/);
    if (!m) return null;
    const projectPath = decodeURIComponent(m[1]);
    const rest = m[2];
    const project = `${location.host}/${projectPath}`;
    let r;
    if ((r = rest.match(/^merge_requests\/(\d+)/))) return { project, projectPath, mr: r[1] };
    if ((r = rest.match(/^(?:tree|blob|commits|raw|blame|network|graphs|find_file)\/(.+)$/)))
      return { project, ref: decodeURIComponent(r[1]) };
    if ((r = rest.match(/^compare\/[^.]+\.\.\.?(.+)$/))) return { project, ref: decodeURIComponent(r[1]) };
    if ((r = rest.match(/^pipelines\?.*ref=([^&]+)/))) return { project, ref: decodeURIComponent(r[1]) };
    return null;
  }

  async function resolveRef(loc) {
    if (!loc.mr) return loc.ref;
    const res = await fetch(`/api/v4/projects/${encodeURIComponent(loc.projectPath)}/merge_requests/${loc.mr}`,
      { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`GitLab API ${res.status}`);
    return (await res.json()).source_branch;
  }

  const send = (msg) => new Promise((resolve) => chrome.runtime.sendMessage(msg, resolve));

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

  async function act(msg, btn) {
    btn.disabled = true;
    const r = await send(msg);
    btn.disabled = false;
    if (!r || !r.ok) alert('Orca: ' + ((r && r.error) || 'no response'));
  }

  function render(ref, result, error) {
    const p = panel();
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
          onclick: (e) => act({ cmd: 'openWorktree', worktree: w.id }, e.currentTarget) }, 'Open')));
      if (!w.sessions.length) body.append(el('div', { class: 'osp-empty' }, 'No open sessions.'));
      for (const s of w.sessions) {
        const label = [s.agent, s.type === 'chat' ? 'Chat' : null].filter(Boolean).join(' · ') || 'Terminal';
        const msg = s.terminal ? { cmd: 'focusTerminal', terminal: s.terminal } : { cmd: 'openWorktree', worktree: w.id };
        body.append(el('div', { class: 'osp-session', title: s.message || s.title || '',
          onclick: (e) => act(msg, e.currentTarget) },
          el('div', { class: 'osp-row' },
            el('span', { class: `osp-state osp-${s.state || 'none'}` }, s.state || '–'),
            el('span', { class: 'osp-agent' }, label),
            el('span', { class: 'osp-time' }, ago(s.updatedAt))),
          el('div', { class: 'osp-title' }, s.title || ''),
          s.message ? el('div', { class: 'osp-msg' }, s.message) : null));
      }
    }
    p.append(body);
  }

  let lastKey = null;
  async function refresh(force = false) {
    const loc = parseLocation();
    if (!loc) { document.getElementById(PANEL_ID)?.remove(); lastKey = null; return; }
    const key = location.pathname;
    if (!force && key === lastKey) return;
    lastKey = key;
    try {
      const ref = await resolveRef(loc);
      const r = await send({ cmd: 'sessions', project: loc.project, ref });
      if (!r || !r.ok) return render(ref, null, (r && r.error) || 'Native host not reachable');
      render(ref, r.result);
    } catch (e) {
      render(null, null, String(e.message || e));
    }
  }

  refresh();
  // GitLab navigates partly client-side; also refresh periodically for live state.
  let lastUrl = location.href;
  new MutationObserver(() => { if (location.href !== lastUrl) { lastUrl = location.href; refresh(); } })
    .observe(document, { subtree: true, childList: true });
  setInterval(() => { if (!document.hidden) refresh(true); }, 15000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(true); });
})();
