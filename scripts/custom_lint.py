#!/usr/bin/env python3
"""Repo-specific static checks (the "custom lint" stage of CI).

Generic linters cannot know this repo's conventions, so encode them here.
Each check returns a list of "file:line: message" problems; any problem
fails the run. Add a check by writing a function and appending it to
CHECKS at the bottom of this file.
"""

from __future__ import annotations

import pathlib
import re
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent

SKIP_DIRS = {".git", "node_modules", "dist", "target", ".venv", "__pycache__", ".angular"}
SKIP_SUFFIXES = {
    ".png", ".jpg", ".jpeg", ".gif", ".ico", ".woff", ".woff2", ".ttf",
    ".pdf", ".jar", ".lock", ".map",
}

# Credential shapes that must never be committed. Add new ones as they are
# encountered; the point is to fail the build before they land.
SECRET_PATTERNS = [
    ("OpenShift token", re.compile(r"\bsha256~[A-Za-z0-9_-]{20,}")),
    ("GitHub token", re.compile(r"\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})")),
    ("AWS access key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("Slack token", re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}")),
    ("private key", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
]
# Values that look like a secret pattern but are placeholders.
PLACEHOLDER = re.compile(r"(CHANGE_ME|<[^>]+>|\$\{\{|\$\{|\bexample\b|\bxxxx)", re.IGNORECASE)


def tracked_files() -> list[pathlib.Path]:
    """Files tracked by git (so local, gitignored .env files are ignored)."""
    try:
        out = subprocess.run(
            ["git", "ls-files", "-z"], cwd=ROOT,
            capture_output=True, text=True, check=True,
        ).stdout
        return [ROOT / name for name in out.split("\0") if name]
    except (OSError, subprocess.CalledProcessError):
        return [p for p in ROOT.rglob("*") if p.is_file()]


def readable(files: list[pathlib.Path]):
    for p in files:
        if any(part in SKIP_DIRS for part in p.parts) or p.suffix.lower() in SKIP_SUFFIXES:
            continue
        yield p


def check_license() -> list[str]:
    if not (ROOT / "LICENSE").is_file():
        return ["LICENSE: missing (this project is MIT licensed)"]
    return []


def check_secrets() -> list[str]:
    problems = []
    for p in readable(tracked_files()):
        try:
            lines = p.read_text(errors="ignore").splitlines()
        except OSError:
            continue
        for i, line in enumerate(lines, 1):
            for label, pattern in SECRET_PATTERNS:
                if pattern.search(line) and not PLACEHOLDER.search(line):
                    problems.append(f"{p.relative_to(ROOT)}:{i}: possible {label} committed")
    return problems


def check_dockerfile_bases() -> list[str]:
    problems = []
    for p in tracked_files():
        if not p.name.startswith("Dockerfile") or not p.is_file():
            continue
        for i, line in enumerate(p.read_text(errors="ignore").splitlines(), 1):
            if line.strip().upper().startswith("FROM ") and ":latest" in line:
                problems.append(f"{p.relative_to(ROOT)}:{i}: pin the base image instead of :latest")
    return problems


def check_k8s_namespace() -> list[str]:
    base = ROOT / "deploy" / "kubernetes" / "base"
    kfile = base / "kustomization.yaml"
    if not kfile.is_file():
        return []
    if re.search(r"^namespace:", kfile.read_text(), re.MULTILINE):
        return []
    problems = []
    for p in sorted(base.glob("*.yaml")):
        if p.name != "kustomization.yaml" and "namespace:" not in p.read_text(errors="ignore"):
            problems.append(
                f"{p.relative_to(ROOT)}: set metadata.namespace or a namespace in the base kustomization"
            )
    return problems


CHECKS = [
    check_license,
    check_secrets,
    check_dockerfile_bases,
    check_k8s_namespace,
]


def main() -> int:
    failed = False
    for check in CHECKS:
        problems = check()
        if problems:
            failed = True
            print(f"[FAIL] {check.__name__}")
            for problem in problems:
                print(f"  {problem}")
        else:
            print(f"[ok]   {check.__name__}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
