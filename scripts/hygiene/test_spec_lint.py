import hashlib
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


SCRIPT = Path(__file__).with_name("spec_lint.py").resolve()
PATTERN_HASHES = {
    "person": "8195662ff10bead3954a5be6d358718f50e7ecd7df7b63c03b241d9752e658eb",
    "machine": "88ffb88fabb979003b523c886839acc3e3ef5ae93b613995f934e20ae770d686",
    "timestamp": "3fe1b6b6f942a5d505883567d4a7defc4ff691ea969164e6af02c5122324c230",
    "relay": "a7c1b42c85887304c86b2fe154ea8e8e2d59f13b5aab299e1f6018a9438418d8",
    "bot": "ce437efb62bbd566c2bd8555dad0cd05da2739d76906eaab67d22ecc69374b15",
    "decision-trail": "c46c61c821a1fb81f8f1a187ab345b958bc5e368fcc0895b730c2ada66618dc2",
    "process": "e08321a3d07af2f0220545e67cc1e682cb17c459598c2f9f0f8015f45eafcd2e",
    "model-seat": "f4843ad227cc989af1897f3622a0485c81f674e51065bb0c8453ee18d8693dc1",
    "bad-heading": "a87aae261d1d3d0d038c673d448e9e046b0a9296158b53f81dd33240ff21e5a4",
}


class SpecLintTest(unittest.TestCase):
    def setUp(self):
        environment = patch.dict(os.environ)
        environment.start()
        self.addCleanup(environment.stop)
        os.environ.pop("SPEC_LINT_NAMES", None)

    def test_pattern_identity(self):
        lint = runpy.run_path(str(SCRIPT))
        patterns = lint["PROVENANCE"] + lint["SPEC_ONLY"] + [("bad-heading", lint["BAD_HEADING"])]
        actual = {
            rule: hashlib.sha256(f"{rx.pattern}|{int(rx.flags)}".encode("utf-8")).hexdigest()
            for rule, rx in patterns
        }
        self.assertEqual(actual, PATTERN_HASHES)

    def test_fixture(self):
        samples = {
            "person": "Ja" "son",
            "machine": "Ber" "tha",
            "timestamp": "9:12 " "AM",
            "relay": "Chief of " "Staff",
            "bot": "Sample" " — " "CTO",
        }
        with tempfile.TemporaryDirectory() as repo:
            spec = Path("openspec/specs/sample/spec.md")
            pr_body = Path("body.txt")
            (Path(repo) / spec).parent.mkdir(parents=True)
            subprocess.run(["git", "init", "--quiet", "--template="], cwd=repo, check=True)

            for expected in ({}, samples):
                body = "Describe the expected behavior.\n" + "".join(f"{sample}\n" for sample in expected.values())
                (Path(repo) / spec).write_text("## Purpose\n\n" + body, encoding="utf-8")
                (Path(repo) / pr_body).write_text(body, encoding="utf-8")
                subprocess.run(["git", "add", "--force", "--", str(spec)], cwd=repo, check=True)

                for args in ((str(spec),), ("--staged",), ("--pr-body", str(pr_body))):
                    with self.subTest(args=args, findings=len(expected)):
                        result = subprocess.run(
                            [sys.executable, str(SCRIPT), *args],
                            cwd=repo, capture_output=True, text=True,
                        )
                        self.assertEqual(result.returncode, int(bool(expected)), result.stdout + result.stderr)
                        lines = result.stdout.splitlines()
                        findings = [line.split(": ", 2)[1:] for line in lines[:-1]]
                        self.assertEqual(findings, [list(item) for item in expected.items()])
                        self.assertTrue(lines[-1].startswith("spec_lint: FAIL" if expected else "spec_lint: PASS"))
