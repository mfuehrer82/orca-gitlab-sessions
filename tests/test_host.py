import importlib.util
import pathlib
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location(
    "host", pathlib.Path(__file__).resolve().parents[1] / "host/orca_sessions_host.py"
)
host = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(host)

PROJECT = "gitlab.example.com/group/repo"
REF = "feature/login"
WORKTREES = [
    {"id": "wt1", "projectId": "git:" + PROJECT, "branch": "refs/heads/" + REF},
    {"id": "wt2", "projectId": "git:" + PROJECT, "branch": REF + "/api"},
    {"id": "wt3", "projectId": "git:gitlab.example.com/other/repo", "branch": REF},
    {"id": "archived", "projectId": "git:" + PROJECT, "branch": REF, "isArchived": True},
]
TERMINALS = [
    {"handle": "t1", "worktreeId": "wt1", "tabId": "tab", "leafId": "leaf"},
    {"handle": "t2", "worktreeId": "wt2", "tabId": "tab", "leafId": "leaf"},
    {"handle": "t3", "worktreeId": "wt3", "tabId": "tab", "leafId": "leaf"},
]


class HostTests(unittest.TestCase):
    def setUp(self):
        def fake_orca(*args, **kwargs):
            if args == ("worktree", "list"):
                return {"worktrees": WORKTREES}
            if args == ("terminal", "list"):
                return {"terminals": TERMINALS}
            if args == ("agent", "list"):
                return {"agents": [{"worktreeId": "wt1", "paneKey": "tab:leaf", "agent": "pi"}]}
            return {"switched": True}

        self.cli = self.enter_patch(patch.object(host, "orca", side_effect=fake_orca))
        self.front = self.enter_patch(patch.object(host, "bring_to_front"))

    def enter_patch(self, patcher):
        self.addCleanup(patcher.stop)
        return patcher.start()

    def request(self, cmd, **kwargs):
        return host.handle({"cmd": cmd, "project": PROJECT, "ref": REF, **kwargs})

    def test_exact_branch_match_does_not_fall_back_to_prefix(self):
        self.assertFalse(host.branch_matches(REF, REF + "/api"))
        self.assertFalse(host.branch_matches(REF, None))
        self.assertFalse(host.branch_matches(REF, ""))
        self.assertTrue(host.branch_matches(REF, REF))
        result = host.sessions(PROJECT, REF + "/missing")
        self.assertEqual(result["worktrees"], [])
        self.cli.assert_called_once_with("worktree", "list")

    def test_exact_project_and_branch_exclude_archived_and_other_workspaces(self):
        result = self.request("sessions")
        self.assertEqual([w["id"] for w in result["worktrees"]], ["wt1"])
        self.assertEqual([s["terminal"] for s in result["worktrees"][0]["sessions"]], ["t1"])
        self.assertEqual([w["id"] for w in host.sessions(PROJECT, REF + "/api")["worktrees"]], ["wt2"])

    def test_missing_ref_is_rejected_before_cli(self):
        for ref in (None, "", " ", 12, "x" * 1025):
            with self.subTest(ref=ref):
                with self.assertRaises(ValueError):
                    host.handle({"cmd": "sessions", "project": PROJECT, "ref": ref})
        self.cli.assert_not_called()

    def test_invalid_messages_are_rejected_before_cli(self):
        for msg in (
            None, [], {}, {"cmd": []}, {"cmd": "run", "command": "ls"},
            {"cmd": "ping", "extra": True}, {"cmd": "focusTerminal", "terminal": "t1"},
            {"cmd": "openWorktree", "project": PROJECT, "ref": REF, "worktree": 123},
            {"cmd": "focusTerminal", "project": PROJECT, "ref": REF, "terminal": "--help"},
            {"cmd": "openWorktree", "project": PROJECT, "ref": REF, "worktree": "a\n"},
        ):
            with self.subTest(msg=msg), self.assertRaises(ValueError):
                host.handle(msg)
        self.cli.assert_not_called()
        self.front.assert_not_called()

    def test_actions_recheck_live_membership(self):
        for cmd, args in (
            ("openWorktree", {"worktree": "wt2"}),
            ("openWorktree", {"worktree": "archived"}),
            ("openWorktree", {"worktree": "wt3"}),
            ("focusTerminal", {"terminal": "t2"}),
            ("focusTerminal", {"terminal": "t3"}),
            ("focusTerminal", {"terminal": "missing"}),
        ):
            with self.subTest(cmd=cmd, args=args), self.assertRaises(ValueError):
                self.request(cmd, **args)
        self.assertTrue(all(call.args[1] == "list" for call in self.cli.call_args_list))
        self.front.assert_not_called()

    def test_valid_actions_use_explicit_ids(self):
        self.request("focusTerminal", terminal="t1")
        self.cli.assert_called_with("terminal", "switch", "--terminal", "t1")
        self.request("openWorktree", worktree="wt1")
        self.cli.assert_called_with("worktree", "activate", "--worktree", "id:wt1")
        self.assertEqual(self.front.call_count, 2)


if __name__ == "__main__":
    unittest.main()
