# Orca Sessions for GitLab

A Chrome extension that shows your open [Orca](https://onorca.dev) sessions for the GitLab branch you are looking at — and jumps to them in Orca with one click.

Open a merge request, a branch tree or a commit list in GitLab, and a small panel in the bottom-right corner lists every Orca workspace on that branch together with its agents (Claude Code, Codex, pi, …) and terminals, including their state and last message.

```
┌──────────────────────────────────────────┐
│ 🐋 Orca · 2 Sessions                     │
├──────────────────────────────────────────┤
│ 1234-my-feature                 [ Open ] │
│ ┌──────────────────────────────────────┐ │
│ │ waiting  pi                    4 min │ │
│ │ PI                                   │ │
│ │ Checking the skill against HEAD …    │ │
│ └──────────────────────────────────────┘ │
│ ┌──────────────────────────────────────┐ │
│ │ –        Terminal             12 min │ │
│ └──────────────────────────────────────┘ │
└──────────────────────────────────────────┘
```

- **Click a session** → Orca switches to that terminal and comes to the front.
- **Open** → Orca opens the whole workspace.
- Click the panel header to collapse or expand it.

## Requirements

- macOS
- [Orca](https://onorca.dev) installed in `/Applications` or `~/Applications`
- `/usr/bin/python3` 3.8 or newer (ships with the Xcode Command Line Tools: `xcode-select --install`)
- Google Chrome or another Chromium-based browser (Brave, Edge, Arc, Vivaldi, Chromium)

## Installation

```bash
git clone https://github.com/mfuehrer82/orca-gitlab-sessions.git
cd orca-gitlab-sessions
./install.sh
```

Then load the extension:

1. Open `chrome://extensions`
2. Turn on **Developer mode** (top right)
3. Click **Load unpacked** and select the `extension/` folder of this repository

The extension ID must be `abblflohmjipllalncfgmlpioafndkbe`. It is pinned through the `key` in `manifest.json`, and the native host only accepts this ID.

> Don't move the repository folder after running `install.sh`. The browser launches the native host from this path. If you do move it, run `./install.sh` again.

### Adding your GitLab instance

The extension works on `gitlab.com` out of the box. For a self-hosted GitLab:

1. Click the extension icon (or open the extension's **Options**)
2. Enter the URL, e.g. `https://gitlab.example.com`, and click **Add**
3. Confirm Chrome's permission prompt and reload your GitLab tabs

**Check connection to Orca** on the same page tests the whole chain: browser → native host → Orca CLI.

## Updating

```bash
git pull
```

Then click the reload icon of the extension in `chrome://extensions`. Run `./install.sh` again only if the release notes say so.

## Uninstalling

```bash
./install.sh --uninstall
```

Then remove the extension in `chrome://extensions`.

## How it works

```
GitLab page ──► content.js ──► background.js ──► native host ──► Orca CLI ──► Orca
  (panel)      detects branch   native messaging  orca_sessions_   worktree / agent /
                                                   host.py          terminal commands
```

Web pages cannot talk to desktop apps, but a Chrome extension can, through [native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging). `install.sh` registers a small Python script (`host/orca_sessions_host.py`, standard library only) with your browsers. The script calls the CLI that ships with Orca (`Orca.app/Contents/Resources/bin/orca`).

| File | Role |
| --- | --- |
| `extension/content.js` | Reads project and branch from the GitLab URL and renders the panel. On merge request pages it gets the source branch from the GitLab API using your existing browser session. |
| `extension/background.js` | Passes requests to the native host and registers the content script for the GitLab hosts you added. |
| `extension/options.html` / `options.js` | Manages GitLab hosts and tests the connection. |
| `host/orca_sessions_host.py` | Matches Orca worktrees by remote URL and branch, lists their agents and terminals, and focuses them. |
| `install.sh` | Registers or removes the native host for all installed Chromium browsers. |

### Matching rules

- **Project:** the GitLab host and path (e.g. `gitlab.example.com/group/repo`) must match the `origin` remote of the Orca repository.
- **Branch:** detected on merge request pages (source branch) and on `tree`, `blob`, `commits`, `blame` and `compare` pages. Other pages, such as the project home page, show no panel.
- Archived Orca workspaces are ignored.
- The panel refreshes every 15 seconds and whenever you return to the tab.

## Privacy

Everything stays on your machine. The extension sends nothing to third parties. The only network request it makes is to the GitLab instance you are viewing, to look up a merge request's source branch. The native host reads Orca state through the local Orca CLI and never touches Orca's auth token.

## Troubleshooting

| Message | Fix |
| --- | --- |
| `Specified native messaging host not found` | Run `./install.sh`. Restart the browser if it still appears. |
| `Access to the specified native messaging host is forbidden` | The extension ID differs from `abblflohmjipllalncfgmlpioafndkbe`. Load the extension from the unmodified `extension/` folder, or set `ORCA_SESSIONS_EXTENSION_ID=<id> ./install.sh`. |
| `Orca · no workspace` | No Orca workspace is checked out on this branch, or the project's `origin` remote points to a different host or path. |
| Panel doesn't appear on a self-hosted GitLab | Add the host in the options and reload the tab. |
| Orca CLI not found | Set `ORCA_CLI=/path/to/orca` before running `./install.sh`, or install Orca to `/Applications`. |

Test the native host without a browser:

```bash
host/orca_sessions_host.py --cli '{"cmd":"ping"}'
host/orca_sessions_host.py --cli '{"cmd":"sessions","project":"gitlab.example.com/group/repo","ref":"my-branch"}'
```

## Limitations

- macOS only for now. Linux and Windows would need other native-host registration paths.
- Chat sessions without a terminal open their workspace, not the chat tab itself.
- The extension does not create new Orca workspaces.

## License

[MIT](LICENSE)
