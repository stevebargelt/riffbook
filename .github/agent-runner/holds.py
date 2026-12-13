#!/usr/bin/env python3
"""holds.py: the hold rules a machine can check in a pull request (agent-review.yml).

A hold stays only where no machine can stand in for the owner. This script reads what the pull
request does, not what its author says it does, and prints one line per reason the pull request
must wait for the owner, or nothing when none applies:

  holds.py check --diff <unified diff> --plans <dir>
      - a destructive migration: what a pull request adds under migrations/, or SQL under
        supabase/, that drops, renames, deletes or truncates data or changes a column's type,
        or a rewrite of a migration already on main (its lines removed);
      - a Terraform plan (`terraform show -json`, one <root>.json per planned root in <dir>) that
        destroys or replaces a stateful resource (a database, storage account, key vault, managed
        identity and the like), or a root whose plan could not run (<root>.failed in <dir>; a
        resource with prevent_destroy fails the plan, so it holds too);
      - checks loosened: a test file deleted, a test removed or skipped, a coverage, mutation or
        other threshold lowered or removed, an assertion removed from a verify skill's journeys, or
        the review's own rules changed (.github/agent-runner/: this file and the scripts the
        review runs; the review workflow; the coding standards).

  holds.py fix-lines <from> <to>
      prints how many lines of code (not tests or docs) the non-merge commits <from>..<to>
      changed on the branch itself (first parent: not main's commits a merge brought in): the
      review's own fixes. Over the workflow's REVIEW_FIX_LINES, they get a second
      review run on the new head before anything merges.

The review loads this file from the base branch (main), never from the pull request's branch,
so a pull request cannot change the rules that review it.
"""
import argparse
import json
import os
import re
import subprocess
import sys

# --- Migrations ---------------------------------------------------------------------------

# Migrations: anything under migrations/, and SQL under supabase/ (not its functions' code).
MIGRATION_PATH = re.compile(r"(^|/)migrations/|(^|/)supabase/.*\.sql$")
# A migration already on main: its lines removed rewrites history the database has run.
APPLIED_MIGRATION = re.compile(r"(^|/)migrations/[^/]*\.sql$|(^|/)migrations/.*/[^/]*\.sql$")
DESTRUCTIVE_SQL = [
    (re.compile(r"\bdrop\s+(table|column|schema|database|view|materialized\s+view|type|function|trigger|policy|sequence|index|constraint)\b", re.I), "drops"),
    (re.compile(r"\brename\s+(column\s+)?(\w+\s+)?to\b|\brename\s+column\b", re.I), "renames"),
    (re.compile(r"\bdelete\s+from\b", re.I), "deletes data"),
    (re.compile(r"\btruncate\b", re.I), "truncates"),
    # COLUMN is optional in ALTER TABLE: "ALTER TABLE t DROP notes" drops a column too.
    (re.compile(r"\balter\s+table\s+(if\s+exists\s+)?(only\s+)?\S+\s+drop\s+(?!constraint\b|default\b|not\b)", re.I), "drops"),
    (re.compile(r"\balter\s+(column\s+)?\S+\s+(set\s+data\s+)?type\b", re.I), "changes a column's type"),
]


def strip_sql_comments(sql):
    return re.sub(r"/\*.*?\*/", " ", re.sub(r"--[^\n]*", "", sql), flags=re.S)


def migration_holds(files):
    reasons = []
    for f in files:
        if not MIGRATION_PATH.search(f["path"]):
            continue
        if APPLIED_MIGRATION.search(f["path"]) and f["removed"] and not f["new"]:
            reasons.append(f"it rewrites a migration already on main ({f['path']})")
            continue
        # The added SQL as one text, so a statement split over lines is read whole.
        code = strip_sql_comments("\n".join(f["added"]))
        for pattern, what in DESTRUCTIVE_SQL:
            m = pattern.search(code)
            if m:
                line = code[code.rfind("\n", 0, m.start()) + 1:].split("\n", 1)[0]
                reasons.append(f"its migration {what} ({f['path']}: {line.strip()[:80]})")
                break
    return reasons


# --- Terraform ----------------------------------------------------------------------------

STATEFUL = re.compile(
    r"(database|db_instance|rds_|_sql|sql_|postgres|mysql|mariadb|cosmosdb|redis|storage|bucket|"
    r"file_share|key_vault|kms_key|user_assigned_identity|managed_identity|"
    r"dynamodb|elasticache|efs_file_system|ebs_volume|disk|bigquery|spanner|firestore|"
    r"supabase_project|backup|recovery_services)", re.I)


def plan_holds(plans_dir):
    reasons = []
    if not plans_dir or not os.path.isdir(plans_dir):
        return reasons
    for name in sorted(os.listdir(plans_dir)):
        path = os.path.join(plans_dir, name)
        if name.endswith(".failed"):
            reasons.append(f"its Terraform plan for {name[:-7]} could not run, so nothing showed what it changes")
            continue
        if not name.endswith(".json"):
            continue
        try:
            with open(path) as fh:
                plan = json.load(fh)
        except (OSError, ValueError):
            reasons.append(f"its Terraform plan {name} could not be read")
            continue
        for rc in plan.get("resource_changes") or []:
            actions = (rc.get("change") or {}).get("actions") or []
            if "delete" not in actions:
                continue
            if rc.get("mode") == "data" or not STATEFUL.search(rc.get("type", "")):
                continue
            verb = "replaces" if "create" in actions else "destroys"
            reasons.append(f"its Terraform plan {verb} {rc.get('address', rc.get('type'))}")
    return reasons


# --- Loosened checks ----------------------------------------------------------------------

TEST_FILE = re.compile(
    r"(^|/)(tests?|spec|__tests__|e2e|[A-Za-z]*Tests|[A-Za-z]*UITests)/|\.(spec|test)\.[a-z]+$|_(test|spec)\.(go|py|rb)$|(^|/)test_[^/]+\.py$")
TEST_DEFINITION = re.compile(
    r"^\s*(it|test|describe)(\.\w+)*\s*\(|^\s*func\s+(Test|test)\w*\s*\(|^\s*(async\s+)?def\s+test_\w*|@Test\b|^\s*#\[test\]")
SKIP = re.compile(
    r"\b(it|test|describe)\.(skip|todo|fixme)\s*\(|\bx(it|describe|test)\s*\(|\bt\.Skip(Now|f)?\s*\(|"
    r"@pytest\.mark\.skip|@unittest\.skip|\bXCTSkip\w*\s*\(|@Disabled\b|#\[ignore\]|\btest\.fixme\b|"
    # .only runs one test and skips every other one in the file.
    r"\b(it|test|describe)\.only\s*\(|\bf(it|describe)\s*\(")
THRESHOLD = re.compile(r"\b(threshold\w*|coverage\w*|fail[_-]under|break|minimum|min_?\w*|high|low|lines|branches|functions|statements|mutation\w*|score)\b", re.I)
# A dependency's version ("^1.2", "1.2.3", "~> 2.0") is not a threshold, whatever the package is
# called; a quoted "80.0" still is.
VERSION = re.compile(r"[\"'](?:[~^<>=]+\s*v?\d|v?\d+\.\d+\.\d+)|~>")
NUMBER = re.compile(r"\d+(?:\.\d+)?")
# A setting whose whole value is a number (`lines: 90,`, `"break": 80`, `fail_under = 85`,
# `threshold: 1%  # drop`, a YAML list item `- lines: 90`), and the keys that name a threshold:
# the whole key, so "highlight.js" is not "high", and "minimist" or "minReplicas" is not a
# minimum. Not read: a key inside an inline object (`{ lines: 90 }`) or a flag
# (`--cov-fail-under=90`); those are left to the reviewer, whose prompt makes a lowered or
# removed threshold, in an inline object or a flag too, a finding (test-holds reads it there).
KEY_NUMBER = re.compile(
    r"""^\s*(?:-\s+)?["']?([\w.-]+)["']?\s*[:=]\s*["']?\d+(?:\.\d+)?%?["']?\s*,?\s*(?:(?://|#).*)?$""")
THRESHOLD_KEY = re.compile(
    r"\w*threshold\w*|\w*coverage\w*|fail[_-]under|break|high|low|lines|branches|functions|statements|"
    r"minimum\w*|min[_-]?(?:lines|branches|functions|statements|score|percent)\w*|mutation\w*|\w*score", re.I)
VERIFY_SKILL = re.compile(r"(^|/)skills/verify[^/]*/")
ASSERTION = re.compile(r"\b(expect|assert\w*|toHave\w*|toBe\w*|toContain|toEqual|must|should|passes if|PASS)\b", re.I)
REVIEW_RULES = re.compile(
    r"(^|/)\.github/agent-runner/|(^|/)agent-review\.ya?ml$|(^|/)docs/agents/coding-standards\.md$|(^|/)CODING_STANDARDS\.md$")
CONFIG = re.compile(r"(^|/)([^/]*\.(json|ya?ml|toml|ini|cfg|config\.[a-z]+|conf\.[a-z]+)|\.[a-z]+rc(\.[a-z]+)?|Makefile|[^/]*\.mk)$")


def numbers(line):
    return [float(n) for n in NUMBER.findall(line)]


def threshold_setting(line):
    """The key of a `key: number` or `key = number` line whose key names a threshold, or None."""
    m = KEY_NUMBER.match(line)
    return m.group(1).lower() if m and THRESHOLD_KEY.fullmatch(m.group(1)) else None


def thresholds_lowered(f):
    """Pairs each removed line with an added line that reads the same but for its numbers, or
    else, for a threshold setting (`lines: 90,`), with an added setting of the same key however
    it is written. A threshold setting removed with none added in its place is a threshold
    removed."""
    added = {NUMBER.sub("#", a).strip(): a for a in f["added"]}
    settings = {}
    for a in f["added"]:
        key = threshold_setting(a)
        if key:
            settings.setdefault(key, a)
    for r in f["removed"]:
        if not THRESHOLD.search(r) or VERSION.search(r):
            continue
        a = added.get(NUMBER.sub("#", r).strip())
        key = threshold_setting(r)
        if a is None and key:
            a = settings.get(key)
            if a is None:
                return f"it removes a threshold ({f['path']}: {r.strip()[:60]})"
        if a is None:
            continue
        if any(new < old for old, new in zip(numbers(r), numbers(a))):
            return f"it lowers a threshold ({f['path']}: {r.strip()[:60]} -> {a.strip()[:60]})"
    return None


def loosened_holds(files):
    reasons = []
    for f in files:
        p = f["path"]
        if REVIEW_RULES.search(p):
            reasons.append(f"it changes the review's own rules ({p})")
            continue
        if TEST_FILE.search(p):
            if f["deleted"]:
                reasons.append(f"it deletes a test file ({p})")
                continue
            gone = sum(1 for l in f["removed"] if TEST_DEFINITION.search(l)) - sum(1 for l in f["added"] if TEST_DEFINITION.search(l))
            if gone > 0:
                reasons.append(f"it removes {gone} test{'s' if gone > 1 else ''} ({p})")
                continue
        skipped = [l for l in f["added"] if SKIP.search(l)]
        if skipped:
            reasons.append(f"it skips a test ({p}: {skipped[0].strip()[:60]})")
            continue
        if VERIFY_SKILL.search(p):
            gone = sum(1 for l in f["removed"] if ASSERTION.search(l)) - sum(1 for l in f["added"] if ASSERTION.search(l))
            if gone > 0 or f["deleted"]:
                reasons.append(f"it makes the verify skill's journeys assert less ({p})")
                continue
        if CONFIG.search(p):
            lowered = thresholds_lowered(f)
            if lowered:
                reasons.append(lowered)
    return reasons


# --- The diff -----------------------------------------------------------------------------


def parse_diff(text):
    """Splits a unified diff (git diff, gh pr diff) into one record per file."""
    files, cur, in_hunk = [], None, False
    for line in text.splitlines():
        if line.startswith("diff --git "):
            m = re.match(r"diff --git a/(.*) b/(.*)$", line)
            cur = {"path": m.group(2) if m else line[11:], "added": [], "removed": [], "deleted": False, "new": False}
            files.append(cur)
            in_hunk = False
        elif cur is None:
            continue
        elif line.startswith("@@"):
            in_hunk = True
        elif in_hunk and line[:1] in ("+", "-"):
            # Inside a hunk, "--- x" is a removed SQL comment, not a file header.
            (cur["added"] if line[0] == "+" else cur["removed"]).append(line[1:])
        elif line.startswith("deleted file mode"):
            cur["deleted"] = True
        elif line.startswith("new file mode"):
            cur["new"] = True
        elif line.startswith("+++ ") or line.startswith("--- "):
            if line.startswith("--- ") and line[4:] == "/dev/null":
                cur["new"] = True
    return files


def check(args):
    with open(args.diff) as fh:
        files = parse_diff(fh.read())
    reasons = migration_holds(files) + plan_holds(args.plans) + loosened_holds(files)
    for r in reasons:
        print(r)


# --- The review's own fixes ---------------------------------------------------------------

# Tests (TEST_FILE, the same paths the loosened-check rules read as tests), fixtures and docs.
NOT_CODE = re.compile(TEST_FILE.pattern + r"|(^|/)fixtures/|\.testing\.[a-z]+$|\.(md|snap)$")


def fix_lines(args):
    out = subprocess.run(["git", "log", "--first-parent", "--no-merges", "--numstat", "--format=", f"{args.since}..{args.to}"],
                         capture_output=True, text=True, check=True).stdout
    n = 0
    for line in out.splitlines():
        parts = line.split("\t")
        if len(parts) == 3 and parts[0].isdigit() and not NOT_CODE.search(parts[2]):
            n += int(parts[0]) + int(parts[1])
    print(n)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("check", help="print one line per hold reason")
    c.add_argument("--diff", required=True, help="the pull request's unified diff against its base")
    c.add_argument("--plans", required=True, help="folder of <root>.json Terraform plans and <root>.failed markers")
    c.set_defaults(func=check)
    f = sub.add_parser("fix-lines", help="count the lines of code commits <since>..<to> changed")
    f.add_argument("since")
    f.add_argument("to")
    f.set_defaults(func=fix_lines)
    args = ap.parse_args()
    args.func(args)


if __name__ == "__main__":
    sys.exit(main())
