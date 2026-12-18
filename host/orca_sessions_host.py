#!/usr/bin/python3
"""Chrome native-messaging host: exposes Orca sessions for a GitLab project/branch."""
import json, os, struct, subprocess, sys

ORCA = os.environ.get("ORCA_CLI") or next(
    (p for p in ("/Applications/Orca.app/Contents/Resources/bin/orca",
                 os.path.expanduser("~/Applications/Orca.app/Contents/Resources/bin/orca"))
     if os.path.exists(p)), "/Applications/Orca.app/Contents/Resources/bin/orca")
ENV = dict(os.environ, PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin")


def orca(*args, timeout=15):
    p = subprocess.run([ORCA, *args, "--json"], capture_output=True, text=True, timeout=timeout, env=ENV)
    try:
        data = json.loads(p.stdout)
    except ValueError:
        raise RuntimeError((p.stderr or p.stdout or "orca CLI failed").strip()[:500])
    if not data.get("ok"):
        raise RuntimeError(json.dumps(data.get("error") or data)[:500])
    return data["result"]


def short_branch(ref):
    ref = ref or ""
    return ref[len("refs/heads/"):] if ref.startswith("refs/heads/") else ref


def project_key(wt):
    pid = (wt.get("projectId") or "").lower()
    if pid.startswith("git:"):
        pid = pid[4:]
    return pid[:-4] if pid.endswith(".git") else pid


def branch_matches(branch, ref):
    if not ref:
        return True
    return ref == branch or ref.startswith(branch + "/")


def sessions(project, ref):
    project = (project or "").lower().strip("/")
    wts = [w for w in orca("worktree", "list")["worktrees"]
           if not w.get("isArchived") and project_key(w) == project]
    matches = [w for w in wts if branch_matches(short_branch(w.get("branch")), ref)]
    if ref and matches:  # prefer longest branch match (branches may contain '/')
        best = max(len(short_branch(w["branch"])) for w in matches)
        matches = [w for w in matches if len(short_branch(w["branch"])) == best]
    ids = {w["id"] for w in matches}
    terminals = [t for t in orca("terminal", "list").get("terminals", []) if t.get("worktreeId") in ids]
    agents = [a for a in orca("agent", "list").get("agents", []) if a.get("worktreeId") in ids]
    by_pane = {f'{t.get("tabId")}:{t.get("leafId")}': t for t in terminals}
    used = set()
    out = []
    for w in matches:
        items = []
        for a in agents:
            if a["worktreeId"] != w["id"]:
                continue
            t = by_pane.get(a.get("paneKey") or "")
            if t:
                used.add(t["handle"])
            items.append({
                "type": a.get("kind"), "agent": a.get("agent"), "state": a.get("state"),
                "title": a.get("title"), "message": a.get("lastAssistantMessage"),
                "updatedAt": a.get("updatedAt"), "terminal": t["handle"] if t else None,
                "sessionId": a.get("orcaSessionId"),
            })
        for t in terminals:
            if t["worktreeId"] == w["id"] and t["handle"] not in used:
                items.append({"type": "terminal", "agent": None, "state": None,
                              "title": t.get("title"), "message": None,
                              "updatedAt": t.get("lastOutputAt"), "terminal": t["handle"]})
        items.sort(key=lambda i: i.get("updatedAt") or 0, reverse=True)
        out.append({"id": w["id"], "name": w.get("displayName"), "branch": short_branch(w.get("branch")),
                    "path": w.get("path"), "status": w.get("workspaceStatus"), "sessions": items})
    return {"worktrees": out, "projectWorktrees": len(wts)}


def bring_to_front():
    subprocess.run(["/usr/bin/open", "-a", "Orca"], capture_output=True, timeout=10)


def handle(msg):
    cmd = msg.get("cmd")
    if cmd == "ping":
        return {"worktrees": len(orca("worktree", "list")["worktrees"])}
    if cmd == "sessions":
        return sessions(msg.get("project"), msg.get("ref"))
    if cmd == "focusTerminal":
        r = orca("terminal", "switch", "--terminal", msg["terminal"])
        bring_to_front()
        return r
    if cmd == "openWorktree":
        r = orca("worktree", "activate", "--worktree", "id:" + msg["worktree"])
        bring_to_front()
        return r
    raise RuntimeError("unknown cmd: %r" % cmd)


def read():
    raw = sys.stdin.buffer.read(4)
    if len(raw) < 4:
        return None
    return json.loads(sys.stdin.buffer.read(struct.unpack("<I", raw)[0]))


def write(obj):
    data = json.dumps(obj).encode()
    sys.stdout.buffer.write(struct.pack("<I", len(data)) + data)
    sys.stdout.buffer.flush()


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--cli":  # manual test: --cli '{"cmd":...}'
        print(json.dumps(handle(json.loads(sys.argv[2])), indent=2))
        sys.exit()
    msg = read()
    if msg is not None:
        try:
            write({"ok": True, "result": handle(msg)})
        except Exception as e:  # noqa
            write({"ok": False, "error": str(e)})
