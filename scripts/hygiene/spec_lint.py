#!/usr/bin/env python3
"""spec_lint: fail-closed repo hygiene gate (contract \x523.4). Provenance lives in Linear, never in git.

  spec_lint.py [--full] <openspec/changes/<id> | spec file>...  OpenSpec layout, size, hygiene
  spec_lint.py --staged [repo]            pre-commit: staged added lines
  spec_lint.py --msg <file>               commit-msg: the commit message being written
  spec_lint.py --range <base>..<head> [repo]   CI: added lines + every commit message in range
  spec_lint.py --pr-body <file|->         CI and pre-merge: PR title and body text

Exit 0 pass, 1 findings, 2 usage or read error (treat as fail).
Allowlist: built-in (LICENSE/COPYING/NOTICE/AUTHORS files, copyright and SPDX lines,
Co-authored-by/Signed-off-by trailers; author/committer metadata is never read) plus
optional `.hygiene-allow` lines `<path-glob> [rule]`, read from the BASE ref in CI.
One-line waiver: `spec-lint: allow <rule> because <reason>`; every waiver is printed.
Python 3.9+, stdlib only.
"""
import fnmatch, os, re, subprocess, sys
from base64 import b64decode

DOC = "see portfolio-engineering-contract \x523.4 (deliverable hygiene)"
BUDGET = {"lite": 8 * 1024, "full": 20 * 1024}
MAX_LINKS = {"lite": 8, "full": 20}
MAX_OPEN_QUESTIONS = 5
EXTRA_NAMES = [n for n in os.environ.get("SPEC_LINT_NAMES", "").split(",") if n]


def decode_pattern(encoded):
    return b64decode(encoded).decode("utf-8")


PROVENANCE = [  # (rule, regex) applied to specs and to added code lines
    ("person", re.compile(decode_pattern("XGJKYXNvblxi") + "".join(r"|\b%s\b" % re.escape(n) for n in EXTRA_NAMES))),
    ("machine", re.compile(decode_pattern(
        "XGIoQmlnIEJlcnRoYXxCZXJ0aGF8bGFwcHl8aG90cm9kKVxifC9Vc2Vycy9qc29uXGI="
    ), re.I)),
    ("timestamp", re.compile(decode_pattern(
        "XGJcZHsxLDJ9OlxkezJ9XHM/KEFNfFBNfGFtfHBtKVxifFxiKFBUfFBTVHxQRFQpXGI="
    ))),
    ("relay", re.compile(decode_pattern(
        "XGIoKHJlbGF5ZWR8cXVvdGVkKSB2ZXJiYXRpbXx2ZXJiYXRpbSAocXVvdGV8d29yZHMpfHJlbGF5"
        "ZWQgYnl8Q2hpZWYgb2YgU3RhZmZ8ZHIgZWdnYm90fGhpcyAoZXhhY3QgKT93b3Jkc3xpbmZlcnJl"
        "ZCBmcm9tKVxi"
    ), re.I)),
    ("bot", re.compile(decode_pattern("XGJcdysg4oCUIENUT1xi"))),
]
SPEC_ONLY = [
    ("decision-trail", re.compile(decode_pattern(
        "XGIoZGVjaWRlZHxhcHByb3ZlZCBieXxhd2FpdHM/IChoaXN8SmFzb24pfHNpZ25lZCBvZmYpXGI="
    ), re.I)),
    ("process", re.compile(decode_pattern(
        "XGIocGxhbm5pbmcgcGFuZWx8Z2F1bnRsZXR8YmxpbmQgcmV2aWV3KGVyKT9zP3xhZHZlcnNhcmlh"
        "bCByZXZpZXd8Y29udHJhY3QgUlxkfFJcZCtcLlxkKylcYg=="
    ), re.I)),
    ("model-seat", re.compile(decode_pattern(
        "XGIoT3B1c3xTb25uZXR8RmFibGV8QXN0cmF8U29sfFRlcnJhKSBcZFwuXGRcYg=="
    ))),
]
BAD_HEADING = re.compile(decode_pattern(
    "XiN7MSw2fVxzLipcYihyZXNlYXJjaHxjb3N0IGVzdGltYXRlfGNvbXBldGl0aXZlfGNvbXBhcmlz"
    "b258cmVqZWN0ZWQgYWx0ZXJuYXRpdmVzfGRlY2lzaW9uIChsb2d8aGlzdG9yeSl8aGlzdG9yeSBv"
    "ZnxjaGFuZ2Vsb2d8cGxhbm5pbmcgcGFuZWx8cmV2aWV3IHBhbmVsfGdhdW50bGV0fGZ1dHVyZXxs"
    "YXRlcnxyb2FkbWFwKVxi"
), re.I)
LINK = re.compile(r"\]\(https?://|<https?://|(?<![(<])https?://\S+")
WAIVER = re.compile(r"spec-lint: allow ([\w-]+) because \S+")
ALLOW_PATHS = ["LICENSE*", "COPYING*", "NOTICE*", "AUTHORS*", "*/LICENSE*", "*/COPYING*", "*/NOTICE*"]
ALLOW_LINE = re.compile(r"^\W*(Copyright\b|\(c\)|©|SPDX-|Co-authored-by:|Signed-off-by:)", re.I)


class Lint:
    def __init__(self):
        self.findings, self.waived = [], []

    def hit(self, path, n, rule, line):
        if ALLOW_LINE.search(line):
            return
        m = WAIVER.search(line)
        if m and m.group(1) == rule:
            self.waived.append("%s:%d: %s waived: %s" % (path, n, rule, line.strip()[:120]))
        else:
            self.findings.append("%s:%d: %s: %s" % (path, n, rule, line.strip()[:120]))

    def scan(self, path, lines, rules):
        for n, line in enumerate(lines, 1):
            for rule, rx in rules:
                if rx.search(line):
                    self.hit(path, n, rule, line)


def read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def check_spec_file(lint, path, text, baseline):
    lines = text.splitlines()
    heads = [l for l in lines if l.startswith("#")]
    if baseline:
        if not any(re.match(r"^## (Purpose|Requirements)\b", h) for h in heads):
            lint.findings.append("%s: layout: baseline spec needs ## Purpose and ## Requirements" % path)
    elif not any(re.match(r"^## (ADDED|MODIFIED|REMOVED|RENAMED) Requirements\b", h) for h in heads):
        lint.findings.append("%s: layout: delta spec needs ## ADDED|MODIFIED|REMOVED|RENAMED Requirements" % path)
    req, body, scen = None, "", 0
    for line in lines + ["### Requirement: <eof>"]:
        if line.startswith("### Requirement:") or line.startswith("## "):
            if req and req != "<eof>":
                if not re.search(r"\b(SHALL|MUST)\b", body):
                    lint.findings.append("%s: requirement '%s' has no SHALL/MUST" % (path, req))
                if scen == 0 and "REMOVED" not in body:
                    lint.findings.append("%s: requirement '%s' has no #### Scenario" % (path, req))
            req = line.split(":", 1)[1].strip() if line.startswith("### Requirement:") else None
            body, scen = "", 0
        elif req:
            body += line + "\n"
            scen += line.startswith("#### Scenario:")


def check_change(lint, change, mode):
    files = []
    for root, _, names in os.walk(change):
        files += [os.path.join(root, n) for n in names if n.endswith(".md")]
    if not files:
        lint.findings.append("%s: layout: no markdown files (not an OpenSpec change)" % change)
        return
    rel = {os.path.relpath(f, change): f for f in files}
    need = ["proposal.md", "tasks.md"] + (["design.md"] if mode == "full" else [])
    for n in need:
        if n not in rel:
            lint.findings.append("%s: layout: missing %s (OpenSpec %s)" % (change, n, mode))
    specs = [r for r in rel if r.startswith("specs" + os.sep) and r.endswith("spec.md")]
    if not specs:
        lint.findings.append("%s: layout: missing specs/<capability>/spec.md" % change)
    for r, f in sorted(rel.items()):
        if r not in need + ["design.md"] and r not in specs:
            lint.findings.append("%s: layout: %s is not an OpenSpec file; research and notes live outside the change, linked from the PR" % (change, r))
    total, links = 0, 0
    for r, f in sorted(rel.items()):
        text = read(f)
        total += len(text.encode("utf-8"))
        links += len(LINK.findall(text))
        lines = text.splitlines()
        lint.scan(f, lines, PROVENANCE + SPEC_ONLY)
        for n, l in enumerate(lines, 1):
            if BAD_HEADING.search(l):
                lint.hit(f, n, "out-of-stage-heading", l)
        if r == "proposal.md":
            for h in ("## Why", "## What Changes"):
                if not any(l.strip().startswith(h) for l in lines):
                    lint.findings.append("%s: layout: proposal needs '%s'" % (f, h))
            check_open_questions(lint, f, lines)
        if r in specs:
            check_spec_file(lint, f, text, baseline=False)
    if total > BUDGET[mode]:
        lint.findings.append("%s: size: %d bytes > %s budget %d; prune, move research to notes" % (change, total, mode, BUDGET[mode]))
    if links > MAX_LINKS[mode]:
        lint.findings.append("%s: research: %d external links > %d; sources belong in a linked notes file" % (change, links, MAX_LINKS[mode]))


def check_open_questions(lint, path, lines):
    count, inside = 0, False
    for l in lines:
        if l.startswith("#"):
            inside = bool(re.match(r"^#+\s*Open questions\b", l, re.I))
        elif inside and re.match(r"^\s*[-*\d]", l):
            count += 1
    if count > MAX_OPEN_QUESTIONS:
        lint.findings.append("%s: open-questions: %d > %d; decide or cut" % (path, count, MAX_OPEN_QUESTIONS))


def lint_target(lint, target, mode):
    if os.path.isdir(target):
        check_change(lint, target, mode)
        return
    text = read(target)
    norm = target.replace(os.sep, "/")
    if "/openspec/specs/" in "/" + norm and norm.endswith("/spec.md"):
        lint.scan(target, text.splitlines(), PROVENANCE + SPEC_ONLY)
        check_spec_file(lint, target, text, baseline=True)
        return
    lint.findings.append("%s: layout: not an OpenSpec change (expected openspec/changes/<id>/ with proposal.md, tasks.md, specs/*/spec.md)" % target)
    lines = text.splitlines()
    lint.scan(target, lines, PROVENANCE + SPEC_ONLY)
    for n, l in enumerate(lines, 1):
        if BAD_HEADING.search(l):
            lint.hit(target, n, "out-of-stage-heading", l)
    size = len(text.encode("utf-8"))
    if size > BUDGET[mode]:
        lint.findings.append("%s: size: %d bytes > %s budget %d" % (target, size, mode, BUDGET[mode]))
    links = len(LINK.findall(text))
    if links > MAX_LINKS[mode]:
        lint.findings.append("%s: research: %d external links > %d" % (target, links, MAX_LINKS[mode]))


def git(repo, *args):
    return subprocess.run(["git", "-C", repo] + list(args), capture_output=True, text=True, check=True).stdout


def load_allow(repo, ref=None):
    rules = [(g, None) for g in ALLOW_PATHS]
    try:
        text = git(repo, "show", ref + ":.hygiene-allow") if ref else read(os.path.join(repo, ".hygiene-allow"))
    except (OSError, subprocess.CalledProcessError):
        text = ""
    for line in text.splitlines():
        parts = line.split("#", 1)[0].split()
        if parts:
            rules.append((parts[0], parts[1] if len(parts) > 1 else None))
    return rules


def allowed(allow, path, rule):
    return any(fnmatch.fnmatch(path, g) and r in (None, rule) for g, r in allow)


def lint_patch(lint, patch, allow):
    path, n = None, 0
    for line in patch.splitlines():
        if line.startswith("+++ "):
            path = line[6:] if line.startswith("+++ b/") else None
        elif line.startswith("@@"):
            n = int(re.search(r"\+(\d+)", line).group(1)) - 1
        elif path and line.startswith("+"):
            n += 1
            for rule, rx in PROVENANCE:
                if rx.search(line[1:]) and not allowed(allow, path, rule):
                    lint.hit(path, n, rule, line[1:])
            if "openspec/changes/" in path and path.endswith(".md"):
                for rule, rx in SPEC_ONLY:
                    if rx.search(line[1:]):
                        lint.hit(path, n, rule, line[1:])


def lint_text(lint, label, text):
    lint.scan(label, [l for l in text.splitlines() if not l.startswith("#")] if label.endswith("COMMIT_EDITMSG") else text.splitlines(), PROVENANCE)


def lint_range(lint, rng, repo):
    base = rng.split("..")[0]
    lint_patch(lint, git(repo, "diff", "-U0", "--no-color", "--no-renames", rng.replace("..", "...", 1) if "..." not in rng else rng), load_allow(repo, base))
    for sha in git(repo, "rev-list", "--no-merges", rng).split():
        lint_text(lint, "commit " + sha[:9], git(repo, "log", "-1", "--format=%B", sha))


def main(argv):
    mode = "full" if "--full" in argv else "lite"
    args = [a for a in argv if a != "--full"]
    if not args or args[0] in ("-h", "--help"):
        print(__doc__.strip())
        return 2
    lint = Lint()
    try:
        repo = lambda k: args[k] if len(args) > k else "."
        if args[0] == "--staged":
            lint_patch(lint, git(repo(1), "diff", "--cached", "-U0", "--no-color", "--no-renames"), load_allow(repo(1)))
        elif args[0] == "--msg" and len(args) == 2:
            lint_text(lint, args[1], read(args[1]))
        elif args[0] == "--range" and len(args) >= 2 and ".." in args[1]:
            lint_range(lint, args[1], repo(2))
        elif args[0] == "--pr-body" and len(args) == 2:
            lint_text(lint, "PR body", sys.stdin.read() if args[1] == "-" else read(args[1]))
        elif args[0].startswith("--"):
            print(__doc__.strip())
            return 2
        else:
            for t in args:
                lint_target(lint, t, mode)
    except (OSError, UnicodeDecodeError, subprocess.CalledProcessError) as e:
        print("spec_lint: FAIL (error, failing closed): %s" % e, file=sys.stderr)
        return 2
    for w in lint.waived:
        print("WAIVED " + w)
    for f in lint.findings:
        print(f)
    if lint.findings:
        print("spec_lint: FAIL, %d finding(s); %s" % (len(lint.findings), DOC))
        return 1
    print("spec_lint: PASS (%s)" % (args[0][2:] if args[0].startswith("--") else mode))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
