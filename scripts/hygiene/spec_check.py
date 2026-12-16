#!/usr/bin/env python3
"""Spec and message hygiene checker (Python 3 standard library only).

Usage:
  spec_check.py ci               GitHub Actions; reads GITHUB_EVENT_NAME and GITHUB_EVENT_PATH.
                                 pull_request: changes in merge-base(base, head)..head, plus PR title and body.
                                 push: changes in before..after.
  spec_check.py range BASE HEAD  Changes and commit messages in BASE..HEAD.
  spec_check.py staged           pre-commit: staged added text and staged OpenSpec changes.
  spec_check.py message FILE     commit-msg: one commit message file.

Local hooks are opt-in per clone:  git config core.hooksPath scripts/hygiene/hooks

Added text, commit messages and the PR title and body are checked without scanning untouched files. Every OpenSpec change directory touched by the change is checked as it exists
in HEAD (or the index for `staged`); a directory that no longer exists there is skipped.

Exit 0 when clean, 1 on violations, 2 when the input cannot be checked (fail closed).
"""

import json
import os
import re
import subprocess
import sys

LITE_LIMIT = 8 * 1024
FULL_LIMIT = 20 * 1024
MAX_OPEN_QUESTIONS = 5

_PLACEHOLDER = r"(?:you|your-?name|user|username|name|example|runner|me)\b"
HOME_PATH = re.compile(
    r"(?<![\w.~$-])(?:"
    r"/Users/(?!(?:Shared|" + _PLACEHOLDER + r"))[A-Za-z0-9][\w.-]*"
    r"|/home/(?!(?:linuxbrew|" + _PLACEHOLDER + r"))[A-Za-z0-9][\w.-]*/"
    r"|[A-Za-z]:\\Users\\(?!(?:Public|Default|" + _PLACEHOLDER + r"))[A-Za-z0-9][\w.-]*)"
)
PRIVATE_LINK = re.compile(
    r"https?://(?:[\w-]+\.)*(?:"
    r"linear\.app/|atlassian\.net/|slack\.com/(?:archives|client)/|app\.slack\.com/"
    r"|notion\.so/|discord(?:app)?\.com/channels/|teams\.microsoft\.com/|app\.asana\.com/"
    r"|app\.clickup\.com/|chatgpt\.com/(?:c|share)/|chat\.openai\.com/|claude\.ai/(?:chat|code|project|share)"
    r")",
    re.I,
)
# Only keyword-led keys, so UTF-8, SHA-256 and similar tokens in prose never match.
TRACKER_KEY = re.compile(
    r"(?:\b(?:refs?|fix(?:es|ed)?|close[sd]?|resolve[sd]?|ticket|issue|part of)\b[:\s]+|\bTODO\()"
    r"(?!(?:CVE|CWE|GHSA|RFC|ISO|UTF|SHA|TLS|HTTP)-)[A-Z][A-Z0-9]{1,9}-\d+\b",
    re.I,
)
THREAD_ID = re.compile(
    r"\b[\w-]+-thread://|"
    r"\b(?:thread|session|conversation|chat)[ _-]?(?:id)?\s*[:=#]?\s*"
    r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b",
    re.I,
)
# Capitalized keys only: lowercase `score: 5` is ordinary code or config.
_LEAD = r"^\s*(?:(?:[-*+>]|\d+[.)])\s+)*(?:\*\*|__)?"
SCORE_NOTE = re.compile(
    _LEAD + r"(?:Risk(?: (?:[Tt]ier|[Ll]evel|[Ss]core|[Rr]ating))?|Merge [Tt]ier"
    r"|(?:Quality |Review |Confidence |Risk )?Score|Confidence|RISK|SCORE)"
    r"(?:\*\*|__)?\s*[:=]\s*(?:\*\*|__)?\s*(?i:low|medium|high|critical|green|yellow|red|\d+(?:\.\d+)?\s*(?:/\s*\d+|%)?)\b"
)
PROVENANCE_NOTE = re.compile(_LEAD + r"(?:Provenance|PROVENANCE|Review [Rr]eceipts?)(?:\*\*|__)?\s*:")
INLINE_NOTE = re.compile(r"[\[(]\s*(?:risk|score|confidence|provenance)\s*[:=][^\])\n]*[\])]", re.I)
TIER_MARK = re.compile("[\U0001F7E2\U0001F7E1\U0001F534]\\s*(?:tier|risk)\\b|\\b(?:tier|risk)\\s*[:=]?\\s*[\U0001F7E2\U0001F7E1\U0001F534]", re.I)
TRAILER = re.compile(
    r"^\s*(?:co-authored-by|generated-by|generated-with|assisted-by|ai-assisted(?:-by)?|ai-generated|created-with|made-with)\s*:",
    re.I,
)
GENERATED_FOOTER = re.compile(
    r"^\W*(?:generated|created|written|made)\s+(?:with|by|using)\s+\[[^\]]+\]\(https?://", re.I
)

TEXT_RULES = [
    ("personal home path", HOME_PATH),
    ("private tracker or chat link", PRIVATE_LINK),
    ("private tracker reference", TRACKER_KEY),
    ("private thread reference", THREAD_ID),
    ("internal score or risk annotation", SCORE_NOTE),
    ("internal provenance annotation", PROVENANCE_NOTE),
    ("internal score or risk annotation", INLINE_NOTE),
    ("internal tier annotation", TIER_MARK),
]
MESSAGE_RULES = TEXT_RULES + [
    ("attribution trailer", TRAILER),
    ("attribution footer", GENERATED_FOOTER),
]

FULL_SHA = re.compile(r"[0-9a-f]{40}(?:[0-9a-f]{24})?")
HUNK = re.compile(rb"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@")
HEADING = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")
LIST_ITEM = re.compile(r"^(?:[-*+]|\d+[.)])\s+\S")
CHECKBOX = re.compile(r"^\s*[-*+]\s+\[[ xX]\]\s+\S", re.M)


class CheckError(Exception):
    """The input cannot be checked; the caller fails closed."""


def git(*args):
    cmd = ["git", "--literal-pathspecs", "-c", "core.quotePath=false", *args]
    try:
        r = subprocess.run(cmd, capture_output=True, check=False)
    except OSError as e:
        raise CheckError(f"cannot run git: {e}") from e
    if r.returncode:
        raise CheckError(f"git {args[0]} failed: {r.stderr.decode('utf-8', 'replace').strip()}")
    return r.stdout


def resolve(rev, strict):
    if strict:
        if not isinstance(rev, str) or not FULL_SHA.fullmatch(rev):
            raise CheckError(f"expected a full commit id, got {rev!r}")
        if set(rev) == {"0"}:
            raise CheckError("missing base commit (all-zero id)")
    return git("rev-parse", "--verify", "--quiet", "--end-of-options", rev + "^{commit}").decode().strip()


def safe_path(raw):
    try:
        p = raw.decode("utf-8")
    except UnicodeDecodeError as e:
        raise CheckError(f"path is not valid UTF-8: {raw!r}") from e
    bad = (
        not p
        or p.startswith("/")
        or any(c in p for c in '"\\')
        or any(ord(c) < 32 or ord(c) == 127 for c in p)
        or any(part in ("", ".", "..") for part in p.split("/"))
    )
    if bad:
        raise CheckError(f"unsafe path: {p!r}")
    return p


def diff_args(base, head):
    return ["--cached"] if head is None else [base, head]


def changed_paths(args):
    out = git("diff", "--no-renames", "--name-only", "-z", "--no-relative", *args)
    return [safe_path(p) for p in out.split(b"\0") if p]


# Rename detection must match for the binary guard and the text hunks.
PATCH_OPTIONS = ("--no-ext-diff", "--no-textconv", "--no-relative", "-M")


def added_lines(args):
    """Yield (path, line number, text) for every added line, with rename detection."""
    out = git(
        "diff", "--no-color", *PATCH_OPTIONS, "-U0",
        "--src-prefix=a/", "--dst-prefix=b/", *args,
    )
    path, in_hunk, n = None, False, 0
    for raw in out.split(b"\n"):
        if raw.startswith(b"diff --git "):
            path, in_hunk = None, False
        elif raw.startswith(b"@@"):
            m = HUNK.match(raw)
            if not m:
                raise CheckError(f"unparsable hunk header: {raw[:80]!r}")
            n, in_hunk = int(m.group(1)), True
        elif not in_hunk:
            if raw.startswith(b"+++ "):
                target = raw[4:].rstrip(b"\t")
                if target == b"/dev/null":
                    path = None
                elif target.startswith(b"b/"):
                    path = safe_path(target[2:])
                else:
                    raise CheckError(f"unparsable diff header: {raw[:80]!r}")
        elif raw.startswith(b"+"):
            try:
                text = raw[1:].decode("utf-8")
            except UnicodeDecodeError as e:
                raise CheckError(f"{path}:{n}: added text is not valid UTF-8") from e
            yield path, n, text.rstrip("\r")
            n += 1


def scan_line(line, rules, where):
    return [f"{where}: {label}" for label, rx in rules if rx.search(line)]


def scan(text, rules, where):
    problems = []
    for i, line in enumerate(text.splitlines(), 1):
        problems += scan_line(line, rules, f"{where} line {i}")
    return problems


def scan_added(args):
    # Attributes can suppress text hunks. Only skip actual binary blobs.
    stats = git("diff", *PATCH_OPTIONS, "--numstat", "-z", "--diff-filter=AMRT", *args)
    fields = iter(stats.split(b"\0"))
    for row in fields:
        if not row:
            break
        added, removed, target = row.split(b"\t", 2)
        if not target:
            # With -z, a rename carries two extra fields, source then destination.
            next(fields)
            target = next(fields)
        if added == removed == b"-":
            path = safe_path(target)
            revision = "" if args == ["--cached"] else args[-1]
            data = git("cat-file", "blob", f"{revision}:{path}")
            if b"\0" not in data[:8000]:
                raise CheckError(f"{path}: Git suppressed a text diff")
    problems = []
    for path, n, text in added_lines(args):
        problems += scan_line(text, TEXT_RULES, f"{path}:{n}")
    return problems


def commit_messages(base, head):
    out = git("log", "-z", "--no-show-signature", "--format=%H%n%B", f"{base}..{head}")
    for entry in out.split(b"\0"):
        if not entry.strip():
            continue
        sha, _, body = entry.partition(b"\n")
        try:
            yield sha.decode("ascii"), body.decode("utf-8")
        except UnicodeDecodeError as e:
            raise CheckError(f"commit {sha[:12]!r} message is not valid UTF-8") from e


def valid_text(label, value, allow_none=False):
    if value is None and allow_none:
        return ""
    if not isinstance(value, str):
        raise CheckError(f"{label} is missing or not text")
    try:
        value.encode("utf-8")
    except UnicodeEncodeError as e:
        raise CheckError(f"{label} is not valid text") from e
    if "\0" in value:
        raise CheckError(f"{label} contains a NUL character")
    return value


# ---------------------------------------------------------------- OpenSpec


def change_files(name, head):
    """Return {path: bytes} for one change directory from HEAD, or from the index if head is None."""
    prefix = f"openspec/changes/{name}/"
    # ls-files -s: "<mode> <sha> <stage>\t<path>"; ls-tree: "<mode> <type> <sha>\t<path>".
    if head is None:
        out, sha_field = git("ls-files", "-s", "-z", "--", prefix), 1
    else:
        out, sha_field = git("ls-tree", "-r", "-z", "--full-tree", head, "--", prefix), 2
    entries = []
    for e in out.split(b"\0"):
        if e:
            meta, p = e.split(b"\t", 1)
            fields = meta.split(b" ")
            entries.append((fields[0], fields[sha_field], p))
    files = {}
    for mode, sha, raw in entries:
        path = safe_path(raw)
        if mode not in (b"100644", b"100755"):
            raise CheckError(f"{path}: unsupported entry mode {mode.decode()}")
        files[path[len(prefix):]] = git("cat-file", "blob", sha.decode("ascii"))
    return files


def md_lines(text):
    """Yield (line number, line) outside fenced code blocks."""
    fence = None
    for n, line in enumerate(text.splitlines(), 1):
        m = re.match(r"\s{0,3}(`{3,}|~{3,})(.*)$", line)
        if fence:
            if m and m.group(1)[0] == fence[0] and len(m.group(1)) >= len(fence) and not m.group(2).strip():
                fence = None
            continue
        if m:
            fence = m.group(1)
            continue
        yield n, line


def sections(text):
    """Return [(level, title, body lines)] where the body runs to the next heading of equal or higher rank."""
    lines = list(md_lines(text))
    heads = [(i, HEADING.match(l)) for i, (_, l) in enumerate(lines)]
    heads = [(i, len(m.group(1)), m.group(2)) for i, m in heads if m]
    out = []
    for k, (i, level, title) in enumerate(heads):
        end = next((j for j, lv, _ in heads[k + 1:] if lv <= level), len(lines))
        out.append((level, title, [l for _, l in lines[i + 1:end]]))
    return out


def has_prose(body):
    return any(l.strip() and not re.fullmatch(r"\s*<!--.*-->\s*", l) for l in body)


def check_spec(path, text):
    problems, delta, section, req, req_line, scenario, reqs = [], False, None, None, 0, False, 0

    def close():
        if req and not scenario and section not in ("REMOVED", "RENAMED"):
            problems.append(f"{path}:{req_line}: requirement has no '#### Scenario:'")

    for n, line in md_lines(text):
        m = HEADING.match(line)
        if not m:
            continue
        level, title = len(m.group(1)), m.group(2)
        if level <= 3:
            close()
            req = None
        if level == 1:
            section = None
        elif level == 2:
            d = re.fullmatch(r"(ADDED|MODIFIED|REMOVED|RENAMED) Requirements", title)
            section = d.group(1) if d else None
            delta = delta or bool(d)
        elif level == 3 and re.match(r"Requirement:\s*\S", title):
            if section is None:
                problems.append(f"{path}:{n}: requirement outside a delta section")
            req, req_line, scenario, reqs = title, n, False, reqs + 1
        elif level == 4 and re.match(r"Scenario:\s*\S", title):
            scenario = True
    close()
    for level, title, body in sections(text):
        if level != 2 or title != "RENAMED Requirements":
            continue
        entries = [line.strip() for line in body if line.strip()]
        if not entries or len(entries) % 2 or any(
            not re.fullmatch(r"-\s+" + ("FROM" if i % 2 == 0 else "TO") +
                             r":\s*`?### Requirement:\s+[^`\s][^`]*`?", line)
            for i, line in enumerate(entries)
        ):
            problems.append(f"{path}: expected complete FROM/TO pairs")
        else:
            reqs += len(entries) // 2
    if not delta:
        problems.append(f"{path}: no '## ADDED|MODIFIED|REMOVED|RENAMED Requirements' section")
    elif not reqs:
        problems.append(f"{path}: no '### Requirement:' entries")
    return problems


def check_change(name, files):
    root = f"openspec/changes/{name}"
    problems, texts = [], {}
    for rel, data in files.items():
        if rel.endswith(".md"):
            try:
                texts[rel] = data.decode("utf-8")
            except UnicodeDecodeError as e:
                raise CheckError(f"{root}/{rel} is not valid UTF-8") from e

    size = sum(len(d) for d in files.values())
    full = "design.md" in files
    if full and not texts["design.md"].strip():
        problems.append(f"{root}: empty design.md")
    limit = FULL_LIMIT if full else LITE_LIMIT
    if size > limit:
        kind = "Full change (with design.md)" if full else "Lite change (no design.md)"
        problems.append(f"{root}: {kind} is {size} bytes; the limit is {limit}")

    if "proposal.md" not in texts:
        problems.append(f"{root}: missing proposal.md")
    else:
        found = {t.lower(): body for lv, t, body in sections(texts["proposal.md"]) if lv == 2}
        for want in ("Why", "What Changes"):
            if want.lower() not in found:
                problems.append(f"{root}/proposal.md: missing '## {want}' section")
            elif not has_prose(found[want.lower()]):
                problems.append(f"{root}/proposal.md: '## {want}' section is empty")

    if "tasks.md" not in texts:
        problems.append(f"{root}: missing tasks.md")
    elif not any(CHECKBOX.match(line) for _, line in md_lines(texts["tasks.md"])):
        problems.append(f"{root}/tasks.md: no '- [ ]' task items")

    specs = sorted(r for r in texts if re.fullmatch(r"specs/[^/]+/spec\.md", r))
    if not specs:
        problems.append(f"{root}: no specs/<capability>/spec.md")
    for rel in specs:
        problems += check_spec(f"{root}/{rel}", texts[rel])

    questions = 0
    for text in texts.values():
        for _lv, title, body in sections(text):
            if re.search(r"\bopen questions?\b", title, re.I):
                questions += sum(1 for l in body if LIST_ITEM.match(l))
    if questions > MAX_OPEN_QUESTIONS:
        problems.append(f"{root}: {questions} open questions; the limit is {MAX_OPEN_QUESTIONS}")
    return problems


def check_openspec(paths, head):
    names = sorted({
        parts[2] for parts in (p.split("/") for p in paths)
        if len(parts) >= 4 and parts[:2] == ["openspec", "changes"] and parts[2] != "archive"
    })
    problems = []
    for name in names:
        files = change_files(name, head)
        if files:  # an empty listing means the change was deleted or moved away
            problems += check_change(name, files)
    return problems


# ---------------------------------------------------------------- modes


def check_range(base, head, extra=()):
    args = diff_args(base, head)
    paths = changed_paths(args)
    problems = scan_added(args)
    for sha, body in commit_messages(base, head):
        problems += scan(body, MESSAGE_RULES, f"commit {sha[:12]}")
    for label, text in extra:
        problems += scan(text, MESSAGE_RULES, label)
    return problems + check_openspec(paths, head)


def check_ci():
    name, path = os.environ.get("GITHUB_EVENT_NAME"), os.environ.get("GITHUB_EVENT_PATH")
    if not name or not path:
        raise CheckError("GITHUB_EVENT_NAME and GITHUB_EVENT_PATH are required")
    try:
        with open(path, "rb") as f:
            event = json.loads(f.read().decode("utf-8"))
    except (OSError, UnicodeDecodeError, ValueError) as e:
        raise CheckError(f"cannot read the event file: {e}") from e
    if not isinstance(event, dict):
        raise CheckError("event file is not a JSON object")

    if name == "pull_request":
        pr = event.get("pull_request")
        if not isinstance(pr, dict):
            raise CheckError("event has no pull_request object")
        base, head = (resolve((pr.get(k) if isinstance(pr.get(k), dict) else {}).get("sha"), True)
                      for k in ("base", "head"))
        merge_base = git("merge-base", base, head).decode().strip()
        title = valid_text("PR title", pr.get("title"))
        if "body" not in pr:
            raise CheckError("PR body is missing")
        body = valid_text("PR body", pr["body"], allow_none=True)
        return check_range(merge_base, head, [("PR title", title), ("PR body", body)])
    if name == "push":
        before, after = resolve(event.get("before"), True), resolve(event.get("after"), True)
        return check_range(before, after)
    raise CheckError(f"unsupported event: {name!r}")


def check_staged():
    args = diff_args(None, None)
    return scan_added(args) + check_openspec(changed_paths(args), None)


def check_message(path):
    try:
        with open(path, "rb") as f:
            raw = f.read()
        text = raw.decode("utf-8")
    except (OSError, UnicodeDecodeError) as e:
        raise CheckError(f"cannot read the commit message: {e}") from e
    text = text.split("# ------------------------ >8 ------------------------", 1)[0]
    text = "\n".join("" if l.startswith("#") else l for l in text.splitlines())
    return scan(text, MESSAGE_RULES, "commit message")


def main(argv):
    try:
        if argv == ["ci"]:
            problems = check_ci()
        elif len(argv) == 3 and argv[0] == "range":
            problems = check_range(resolve(argv[1], False), resolve(argv[2], False))
        elif argv == ["staged"]:
            problems = check_staged()
        elif len(argv) == 2 and argv[0] == "message":
            problems = check_message(argv[1])
        else:
            print(__doc__, file=sys.stderr)
            return 2
    except CheckError as e:
        print(f"spec-check: cannot check: {e}", file=sys.stderr)
        return 2
    for p in problems:
        print(f"spec-check: {p}", file=sys.stderr)
    if problems:
        print(f"spec-check: {len(problems)} problem(s) found", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
