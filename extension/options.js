const list = document.getElementById('hosts');
const status = document.getElementById('status');

function originPattern(input) {
  const url = new URL(/^https?:\/\//.test(input) ? input : `https://${input}`);
  return `${url.protocol}//${url.host}/*`;
}

async function render() {
  const { origins = [] } = await chrome.permissions.getAll();
  list.replaceChildren();
  const custom = origins.filter((o) => /^https?:\/\/[^*]+\/\*$/.test(o));
  if (!custom.length) list.append(Object.assign(document.createElement('li'), { className: 'muted', textContent: 'No custom hosts yet.' }));
  for (const o of custom) {
    const li = document.createElement('li');
    const btn = Object.assign(document.createElement('button'), { textContent: 'Remove' });
    btn.onclick = async () => { await chrome.permissions.remove({ origins: [o] }); render(); };
    li.append(o.replace(/\/\*$/, ''), btn);
    list.append(li);
  }
}

document.getElementById('add').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = document.getElementById('host');
  try {
    const pattern = originPattern(input.value.trim());
    const granted = await chrome.permissions.request({ origins: [pattern] });
    status.className = granted ? 'ok' : 'err';
    status.textContent = granted ? `Added ${pattern.replace(/\/\*$/, '')}` : 'Permission was not granted.';
    if (granted) input.value = '';
  } catch (err) {
    status.className = 'err';
    status.textContent = `Invalid URL: ${err.message}`;
  }
  render();
});

document.getElementById('check').addEventListener('click', () => {
  status.className = ''; status.textContent = 'Checking…';
  chrome.runtime.sendMessage({ cmd: 'ping' }, (r) => {
    if (r && r.ok) { status.className = 'ok'; status.textContent = `OK – Orca CLI reachable (${r.result.worktrees} worktrees).`; }
    else { status.className = 'err'; status.textContent = (r && r.error) || 'No response.'; }
  });
});

render();
