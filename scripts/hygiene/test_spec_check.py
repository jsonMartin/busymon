"""Tests for spec_check.py. Run: python3 -m unittest discover -s scripts/hygiene -p 'test_*.py'"""

import json
import os
import subprocess
import sys
import tempfile
import unittest

CHECKER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "spec_check.py")

HOME = "/Users/" + "fixture/"
PROPOSAL = "# Example\n\n## Why\n\nUsers need it.\n\n## What Changes\n\n- Add the thing.\n"
TASKS = "# Tasks\n\n- [ ] Build the thing.\n"
SPEC = (
    "## ADDED Requirements\n\n### Requirement: Thing\n\nThe app SHALL do the thing.\n\n"
    "#### Scenario: Happy path\n\n- **WHEN** asked\n- **THEN** it works\n"
)
CHANGE = "openspec/changes/add-thing"


def valid_change(root=CHANGE, **extra):
    files = {f"{root}/proposal.md": PROPOSAL, f"{root}/tasks.md": TASKS, f"{root}/specs/thing/spec.md": SPEC}
    files.update({f"{root}/{k}": v for k, v in extra.items()})
    return files


class Repo:
    def __init__(self, tmp):
        self.dir = os.path.join(tmp, "repo")
        home = os.path.join(tmp, "home")
        os.makedirs(home)
        self.env = {
            "PATH": os.environ["PATH"],
            "HOME": home,
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_AUTHOR_NAME": "Test",
            "GIT_AUTHOR_EMAIL": "test@example.invalid",
            "GIT_COMMITTER_NAME": "Test",
            "GIT_COMMITTER_EMAIL": "test@example.invalid",
        }
        self.git("init", "-q", "-b", "main", self.dir, cwd=tmp)

    def git(self, *args, cwd=None):
        r = subprocess.run(["git", *args], cwd=cwd or self.dir, env=self.env, capture_output=True, check=True)
        return r.stdout.decode().strip()

    def write(self, files):
        for path, content in files.items():
            full = os.path.join(self.dir, path)
            if content is None:
                os.remove(full)
                continue
            os.makedirs(os.path.dirname(full), exist_ok=True)
            with open(full, "wb") as f:
                f.write(content if isinstance(content, bytes) else content.encode())

    def commit(self, files, message="feat: change"):
        self.write(files)
        self.git("add", "-A")
        self.git("commit", "-q", "--allow-empty", "-m", message)
        return self.git("rev-parse", "HEAD")

    def check(self, *args, env=None):
        r = subprocess.run(
            [sys.executable, "-I", CHECKER, *args], cwd=self.dir, env={**self.env, **(env or {})},
            capture_output=True, text=True,
        )
        return r.returncode, r.stderr

    def ci(self, event_name, event):
        path = os.path.join(os.path.dirname(self.dir), "event.json")
        with open(path, "w") as f:
            json.dump(event, f)
        return self.check("ci", env={"GITHUB_EVENT_NAME": event_name, "GITHUB_EVENT_PATH": path})


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.repo = Repo(self.tmp.name)
        self.base = self.repo.commit({"README.md": "hello\n"}, "chore: start")

    def tearDown(self):
        self.tmp.cleanup()

    def range_of(self, files, message="feat: change"):
        self.base = self.repo.git("rev-parse", "HEAD")
        head = self.repo.commit(files, message)
        return self.repo.check("range", self.base, head)

    def assertClean(self, result):
        self.assertEqual(result, (0, ""))

    def assertFails(self, result, needle):
        code, err = result
        self.assertEqual(code, 1, err)
        self.assertIn(needle, err)


class TextRules(Base):
    def test_renamed_source_attributes_cannot_hide_text(self):
        contents = "ordinary text\n" * 100
        base = self.repo.commit({".gitattributes": "old.md -diff\n", "old.md": contents})
        self.repo.git("mv", "old.md", "new.md")
        self.repo.write({"new.md": contents + HOME + "work\n"})
        self.repo.git("add", "new.md")
        staged = self.repo.check("staged")
        head = self.repo.commit({})
        for result in [staged, self.repo.check("range", base, head)]:
            with self.subTest(result=result):
                self.assertNotEqual(result[0], 0)
                self.assertIn("new.md", result[1])

    def test_attributes_cannot_hide_text(self):
        self.repo.write({".gitattributes": "notes.md -diff\n", "notes.md": HOME + "work\n"})
        self.repo.git("add", "-A")
        staged = self.repo.check("staged")
        head = self.repo.commit({})
        for result in [staged, self.repo.check("range", self.base, head)]:
            with self.subTest(result=result):
                self.assertNotEqual(result[0], 0)
                self.assertIn("notes.md", result[1])

    def test_binary_asset_can_be_added_and_removed(self):
        self.assertClean(self.range_of({"image.png": b"\x89PNG\r\n\x1a\n\x00\xff"}))
        self.assertClean(self.range_of({"image.png": None}))

    def test_checker_files_are_checked(self):
        for filename in ("spec_check.py", "test_spec_check.py"):
            path = f"scripts/hygiene/{filename}"
            self.assertFails(self.range_of({path: "see " + HOME + "work\n"}), "personal home path")

    def test_private_thread_link_fails(self):
        self.assertFails(self.range_of({"notes.md": "editor-" + "thread://v2/example"}), "private thread")

    def test_planted_home_path_fails(self):
        self.assertFails(self.range_of({"notes.md": "see " + HOME + "project/x\n"}), "notes.md:1: personal home path")

    def test_other_home_path_forms_fail(self):
        for text in ["cd /home/" + "fixture/src/\n", "file://" + HOME + "a\n", "C:\\Users\\" + "fixture\\x\n"]:
            with self.subTest(text=text):
                self.assertFails(self.range_of({"a.txt": text}), "personal home path")

    def test_private_links_and_keys_fail(self):
        cases = {
            "https://" + "linear.app/example/issue/1\n": "private tracker or chat link",
            "https://example." + "atlassian.net/browse/1\n": "private tracker or chat link",
            "https://example." + "slack.com/archives/C01/p1\n": "private tracker or chat link",
            "Refs: " + "EXAMPLE-123\n": "private tracker reference",
            "// TODO(" + "EXAMPLE-9): later\n": "private tracker reference",
            "thread id: " + "00000000-0000-0000-0000-000000000000\n": "private thread reference",
        }
        for text, label in cases.items():
            with self.subTest(text=text):
                self.assertFails(self.range_of({"a.txt": text}), label)

    def test_annotations_fail(self):
        for text in ["Risk: high\n", "- **Score:** 8/10\n", "Confidence: 90%\n", "Provenance: reviewer pass\n",
                     "Done [" + "risk: low]\n", "\U0001F7E2 tier\n"]:
            with self.subTest(text=text):
                self.assertFails(self.range_of({"a.md": text}), "annotation")

    def test_commit_message_rules(self):
        for msg, label in [
            ("feat: x\n\nCo-" + "authored-by: Someone <a@example.invalid>", "attribution trailer"),
            ("feat: x\n\nGenerated with [Tool](https://example.com)", "attribution footer"),
            ("feat: x\n\nSee " + HOME + "notes", "personal home path"),
            ("feat: x\n\nRisk tier: low", "annotation"),
        ]:
            with self.subTest(msg=msg):
                code, err = self.range_of({}, msg)
                self.assertEqual(code, 1, err)
                self.assertRegex(err, "line 3: .*" + label)

    def test_false_positives_stay_clean(self):
        code = (
            "const home = '/home';\nconst users = '/users/:id';\nroute('/Users');\n"
            "score: 5,\nconfidence: 0.9\n"
            "See https://github.com/org/repo/issues/12 and commit 0123456789ab.\n"
            "## [1.2.0] - 2026-12-10\n### Risk\nFixes CVE-2026-12345 and UTF-8, SHA-256 handling.\n"
            "Code generated by protoc. Do not edit.\nPaths like ~/Library/Logs, $HOME/x and /Users/<you>/x.\n"
            "The risk is low when the cable is short.\n"
        )
        msg = "fix: handle UTF-8 (#12)\n\nCloses #12. Follows 0123456.\n\nSigned-off-by: Test <test@example.invalid>"
        self.assertClean(self.range_of({"src/app.ts": code}, msg))

    def test_untouched_text_is_not_scanned(self):
        self.base = self.repo.commit({"old.md": "see " + HOME + "old\n"}, "chore: legacy")
        self.assertClean(self.range_of({"old2.md": "fine\n"}))

    def test_rename_scans_only_changed_lines(self):
        self.base = self.repo.commit({"a.md": "see " + HOME + "old\n" + "line\n" * 20}, "chore: legacy")
        self.repo.git("mv", "a.md", "b.md")
        self.assertClean(self.range_of({}))

    def test_deletion_is_clean(self):
        self.base = self.repo.commit({"a.md": "see " + HOME + "old\n"}, "chore: legacy")
        self.assertClean(self.range_of({"a.md": None}))

    def test_invalid_utf8_fails_closed(self):
        code, err = self.range_of({"a.txt": b"ok\n\xff\xfe bad\n"})
        self.assertEqual(code, 2, err)
        self.assertIn("not valid UTF-8", err)


class OpenSpecRules(Base):
    def test_top_level_rename_cannot_skip_pairs(self):
        files = valid_change()
        files[f"{CHANGE}/specs/thing/spec.md"] = "# RENAMED Requirements\n\n### Requirement: Old\n"
        self.assertFails(self.range_of(files), "delta section")

    def test_rename_requires_pairs(self):
        path = f"{CHANGE}/specs/thing/spec.md"
        header = "## RENAMED Requirements\n"
        old = "- FROM: `### Requirement: Old`\n"
        new = "- TO: `### Requirement: New`\n"
        for entries in ["", old, new, old + new + old]:
            with self.subTest(entries=entries):
                self.assertFails(self.range_of({**valid_change(), path: header + entries}), "FROM/TO")
        self.assertClean(self.range_of({**valid_change(), path: header + old + new}))

    def test_example_task_does_not_count(self):
        files = valid_change()
        files[f"{CHANGE}/tasks.md"] = "~~~md\n- [ ] Example\n~~~\n"
        self.assertFails(self.range_of(files), "no '- [ ]' task items")

    def test_empty_design_cannot_raise_size_limit(self):
        self.assertFails(self.range_of(valid_change(**{"design.md": "  \n", "notes.md": "x" * 9000})), "empty design")

    def test_unnamed_scenario_fails(self):
        files = valid_change()
        files[f"{CHANGE}/specs/thing/spec.md"] = SPEC.replace("Happy path", "")
        self.assertFails(self.range_of(files), "requirement has no")

    def test_valid_change_passes(self):
        self.assertClean(self.range_of(valid_change()))

    def test_planted_missing_why_fails(self):
        files = valid_change()
        files[f"{CHANGE}/proposal.md"] = "# Example\n\n## What Changes\n\n- Add it.\n"
        self.assertFails(self.range_of(files), "missing '## Why' section")

    def test_empty_what_changes_fails(self):
        files = valid_change()
        files[f"{CHANGE}/proposal.md"] = "## Why\n\nBecause.\n\n## What Changes\n\n<!-- todo -->\n"
        self.assertFails(self.range_of(files), "'## What Changes' section is empty")

    def test_missing_tasks_and_specs_fail(self):
        code, err = self.range_of({f"{CHANGE}/proposal.md": PROPOSAL})
        self.assertEqual(code, 1)
        self.assertIn("missing tasks.md", err)
        self.assertIn("no specs/<capability>/spec.md", err)

    def test_requirement_without_scenario_fails(self):
        files = valid_change()
        files[f"{CHANGE}/specs/thing/spec.md"] = SPEC + "\n### Requirement: Other\n\nIt SHALL.\n"
        self.assertFails(self.range_of(files), "requirement has no '#### Scenario:'")

    def test_removed_requirement_needs_no_scenario(self):
        files = valid_change()
        files[f"{CHANGE}/specs/thing/spec.md"] = SPEC + "\n## REMOVED Requirements\n\n### Requirement: Old\n\n**Reason**: gone\n"
        self.assertClean(self.range_of(files))

    def test_heading_inside_code_fence_is_ignored(self):
        files = valid_change()
        files[f"{CHANGE}/specs/thing/spec.md"] = SPEC + "\n```md\n### Requirement: Example only\n```\n"
        self.assertClean(self.range_of(files))

    def test_open_question_limit(self):
        five = "## Open Questions\n\n" + "".join(f"- Q{i}?\n" for i in range(5))
        self.assertClean(self.range_of(valid_change(**{"design.md": "# Design\n\n" + five})))
        files = valid_change(**{"design.md": "# Design\n\n" + five})
        files[f"{CHANGE}/proposal.md"] = PROPOSAL + "\n## Open questions\n\n1. One more?\n"
        self.assertFails(self.range_of(files), "6 open questions; the limit is 5")

    def test_size_limits(self):
        filler = "x" * 9000 + "\n"
        self.assertFails(self.range_of(valid_change(**{"notes.md": filler})), "Lite change (no design.md)")
        self.assertClean(self.range_of(valid_change(**{"notes.md": filler, "design.md": "# Design\n"})))
        self.assertFails(
            self.range_of(valid_change(**{"notes.md": filler * 3, "design.md": "# Design\n"})),
            "Full change (with design.md)",
        )

    def test_whole_change_dir_is_read_from_head(self):
        files = valid_change()
        files[f"{CHANGE}/proposal.md"] = "## What Changes\n\n- x\n"
        self.base = self.repo.commit(files, "docs: draft")
        self.assertFails(self.range_of({f"{CHANGE}/tasks.md": TASKS + "- [ ] More.\n"}), "missing '## Why'")

    def test_deleted_and_archived_changes_are_skipped(self):
        self.base = self.repo.commit(valid_change(), "docs: add change")
        os.makedirs(os.path.join(self.repo.dir, "openspec/changes/archive"), exist_ok=True)
        self.repo.git("mv", CHANGE, "openspec/changes/archive/2026-01-01-add-thing")
        self.assertClean(self.range_of({}))

    def test_renamed_change_dir_is_checked(self):
        bad = valid_change()
        bad[f"{CHANGE}/tasks.md"] = "# Tasks\n\nnone\n"
        self.base = self.repo.commit(bad, "docs: add change")
        self.repo.git("mv", CHANGE, "openspec/changes/add-thing-v2")
        self.assertFails(self.range_of({}), "openspec/changes/add-thing-v2/tasks.md: no '- [ ]' task items")


class Modes(Base):
    def test_missing_body_fails_closed(self):
        event = self.pr_event(self.repo.commit(valid_change()))
        del event["pull_request"]["body"]
        code, error = self.repo.ci("pull_request", event)
        self.assertEqual(code, 2, error)
        self.assertIn("PR body", error)

    def pr_event(self, head, title="feat: add thing", body="Adds the thing.", base=None):
        return {"pull_request": {"title": title, "body": body,
                                 "base": {"sha": base or self.base}, "head": {"sha": head}}}

    def test_pr_clean_and_body_violation(self):
        head = self.repo.commit(valid_change())
        self.assertClean(self.repo.ci("pull_request", self.pr_event(head, body=None)))
        self.assertFails(self.repo.ci("pull_request", self.pr_event(head, body="Ran in " + HOME + "x")),
                         "PR body line 1: personal home path")
        self.assertFails(self.repo.ci("pull_request", self.pr_event(head, title="feat: x [" + "score: 9]")),
                         "PR title line 1")

    def test_pr_uses_merge_base(self):
        self.repo.git("checkout", "-q", "-b", "topic")
        head = self.repo.commit({"a.md": "fine\n"})
        self.repo.git("checkout", "-q", "main")
        advanced = self.repo.commit({"b.md": "see " + HOME + "x\n"}, "chore: other work")
        self.assertClean(self.repo.ci("pull_request", self.pr_event(head, base=advanced)))

    def test_push_range(self):
        after = self.repo.commit({"a.md": "fine\n"})
        self.assertClean(self.repo.ci("push", {"before": self.base, "after": after}))
        bad = self.repo.commit({"b.md": "Refs " + "EXAMPLE-1\n"})
        self.assertFails(self.repo.ci("push", {"before": after, "after": bad}), "private tracker reference")

    def test_missing_or_invalid_input_fails_closed(self):
        head = self.repo.commit({"a.md": "fine\n"})
        cases = [
            self.repo.check("ci"),
            self.repo.ci("pull_request", {}),
            self.repo.ci("pull_request", self.pr_event(head, title=None)),
            self.repo.ci("pull_request", {"pull_request": {"title": "x", "base": {"sha": self.base}}}),
            self.repo.ci("pull_request", self.pr_event("HEAD")),
            self.repo.ci("pull_request", self.pr_event("1" * 40)),
            self.repo.ci("push", {"before": "0" * 40, "after": head}),
            self.repo.ci("workflow_dispatch", {}),
            self.repo.check("ci", env={"GITHUB_EVENT_NAME": "push", "GITHUB_EVENT_PATH": "/nonexistent"}),
            self.repo.check("bogus"),
        ]
        for code, err in cases:
            with self.subTest(err=err):
                self.assertEqual(code, 2, err)

    def test_unsafe_path_fails_closed(self):
        code, err = self.range_of({"bad\\name.txt": "fine\n"})
        self.assertEqual(code, 2, err)
        self.assertIn("unsafe path", err)

    def test_staged_mode(self):
        self.repo.write(valid_change())
        self.repo.git("add", "-A")
        self.assertClean(self.repo.check("staged"))
        self.repo.write({"x.md": "see /home/" + "fixture/work/\n"})
        self.repo.git("add", "x.md")
        self.assertFails(self.repo.check("staged"), "x.md:1: personal home path")

    def test_message_mode_ignores_comments(self):
        path = os.path.join(self.tmp.name, "MSG")
        with open(path, "w") as f:
            f.write("fix: thing\n\n# Co-" + "authored-by: ignored comment\n")
        self.assertClean(self.repo.check("message", path))
        with open(path, "w") as f:
            f.write("fix: thing\n\nCo-" + "authored-by: X <x@example.invalid>\n")
        self.assertFails(self.repo.check("message", path), "attribution trailer")
        self.assertEqual(self.repo.check("message", path + ".missing")[0], 2)

    def test_hooks_block_a_commit(self):
        hooks = os.path.join(os.path.dirname(CHECKER), "hooks")
        self.repo.git("config", "core.hooksPath", hooks)
        target = os.path.join(self.repo.dir, "scripts", "hygiene")
        os.makedirs(target)
        os.symlink(CHECKER, os.path.join(target, "spec_check.py"))
        self.repo.write({"x.md": "see " + HOME + "x\n"})
        self.repo.git("add", "x.md")
        r = subprocess.run(["git", "commit", "-q", "-m", "feat: x"], cwd=self.repo.dir, env=self.repo.env,
                           capture_output=True, text=True)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("personal home path", r.stderr)


if __name__ == "__main__":
    unittest.main()
