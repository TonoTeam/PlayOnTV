#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Zero-dependency quality gate for PlayOnTV (tv-app/).

Mirrors the structural, hygiene, and license gates from phone-dsh:
  spdx-headers      SPDX-License-Identifier: MIT in first 3 lines of .kt/.kts/.js/.mjs/.py
  absolute-paths    no hardcoded host/home/toolchain absolute paths
  private-lan-ips   no hardcoded RFC 1918 private LAN IPv4 literals (10.x, 172.16-31.x, 192.168.x)
  repositories      settings.gradle.kts & *.gradle.kts allow only google() and mavenCentral()
  sdk-levels        app/build.gradle.kts declares minSdk = 26 and targetSdk = 35
  kotlin-stubs      no TODO() or not-implemented stubs in src/main Kotlin sources
  nested-comments   no nested /* block/KDoc comments in src/main Kotlin sources
  required-files    THIRD_PARTY.md, gradle/libs.versions.toml, and scripts/package.json exist
  test-suites       protocol/src/test and app/src/test exist with Kotlin unit tests
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

SKIP_DIR_NAMES = {
    ".git",
    ".gradle",
    ".kotlin",
    "build",
    "node_modules",
    "__pycache__",
}

# Third-party vendored / offline-mirrored asset trees inside app/src/main/assets/
THIRD_PARTY_REL_PREFIXES = (
    "app/src/main/assets/vendor/",
    "app/src/main/assets/offline_cdn/",
)

SPDX_SUFFIXES = {".kt", ".kts", ".js", ".mjs", ".py"}
TEXT_SUFFIXES = {
    ".kt",
    ".kts",
    ".js",
    ".mjs",
    ".py",
    ".toml",
    ".properties",
    ".pro",
    ".md",
    ".json",
    ".xml",
    ".yml",
    ".yaml",
    ".txt",
}

SPDX_RE = re.compile(r"SPDX-License-Identifier:\s*MIT\s*(?:\*/)?\s*$")
STUB_RE = re.compile(r"\bTODO\(|\berror\(\s*\"[^\"]*not implemented", re.IGNORECASE)
MIN_SDK_RE = re.compile(r"\bminSdk\s*=\s*(\d+)\b")
TARGET_SDK_RE = re.compile(r"\btargetSdk\s*=\s*(\d+)\b")
INCLUDE_RE = re.compile(r"\binclude\s*\(([^)]*)\)", re.S)
QUOTED_RE = re.compile(r"[\"']([^\"']+)[\"']")

HARD_FORBIDDEN_REPO_RE = re.compile(
    r"\b(?:mavenLocal|gradlePluginPortal|jcenter|flatDir)\s*\("
    r"|\b(?:maven|ivy)\s*[({]"
    r"|maven\.aliyun\.com",
    re.IGNORECASE,
)

# Built from parts so this script does not flag its own regex definition.
ABS_POSIX_RE = re.compile(
    r"(?<![\w.\->}+)\\])/(?:"
    + "|".join(("Users", "home", "opt/homebrew", "usr/local"))
    + r")(?:/|\b)"
)
ABS_WINDOWS_RE = re.compile(r"(?<![A-Za-z0-9])[A-Za-z]:\\")
IPV4_RE = re.compile(r"(?<![\d.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\d.])")

EXPECTED_MIN_SDK = 26
EXPECTED_TARGET_SDK = 35
EXPECTED_INCLUDES = {":protocol", ":app"}


def read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="replace")


def is_skipped_path(root: Path, path: Path) -> bool:
    rel = path.relative_to(root).as_posix()
    if any(part in SKIP_DIR_NAMES for part in path.relative_to(root).parts):
        return True
    if any(rel.startswith(prefix) for prefix in THIRD_PARTY_REL_PREFIXES):
        return True
    return False


def iter_project_files(root: Path, suffixes: set[str]):
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        if is_skipped_path(root, path):
            continue
        if path.suffix.lower() in suffixes:
            yield path


def strip_c_style_comments(text: str) -> str:
    """Strip // and /* ... */ comments while respecting string literals."""
    collected = []
    in_block = False
    for line in text.splitlines():
        buf = []
        i = 0
        quote = None
        while i < len(line):
            if in_block:
                end = line.find("*/", i)
                if end < 0:
                    i = len(line)
                else:
                    in_block = False
                    i = end + 2
                continue
            ch = line[i]
            if quote is not None:
                buf.append(ch)
                if ch == "\\" and i + 1 < len(line):
                    buf.append(line[i + 1])
                    i += 2
                    continue
                if ch == quote:
                    quote = None
                i += 1
                continue
            if ch in "\"'":
                quote = ch
                buf.append(ch)
                i += 1
                continue
            if line.startswith("//", i):
                break
            if line.startswith("/*", i):
                in_block = True
                i += 2
                continue
            buf.append(ch)
            i += 1
        collected.append("".join(buf))
    return "\n".join(collected)


def check_spdx_headers(root: Path) -> tuple[bool, str]:
    files = list(iter_project_files(root, SPDX_SUFFIXES))
    missing = []
    for path in files:
        lines = read_text(path).splitlines()[:3]
        if not any(SPDX_RE.search(line) for line in lines):
            missing.append(path.relative_to(root).as_posix())
    if missing:
        sample = ", ".join(missing[:8])
        more = f" (+{len(missing) - 8} more)" if len(missing) > 8 else ""
        return False, f"missing SPDX-License-Identifier: MIT in {len(missing)} file(s): {sample}{more}"
    return True, f"{len(files)} source files carry SPDX-License-Identifier: MIT"


def check_absolute_paths(root: Path) -> tuple[bool, str]:
    problems = []
    scanned = 0
    for path in iter_project_files(root, TEXT_SUFFIXES):
        rel = path.relative_to(root).as_posix()
        if rel == "local.properties":
            continue
        scanned += 1
        for number, line in enumerate(read_text(path).splitlines(), start=1):
            if line.lstrip().startswith("#!"):
                continue
            match = ABS_POSIX_RE.search(line) or ABS_WINDOWS_RE.search(line)
            if match:
                problems.append(f"{rel}:{number}: {match.group(0)}")
    if problems:
        return False, "hardcoded absolute path: " + "; ".join(problems[:5])
    return True, f"0 hardcoded absolute paths across {scanned} files"


def is_private_lan_ipv4(a: int, b: int, c: int, d: int) -> bool:
    if any(octet > 255 for octet in (a, b, c, d)):
        return False
    if a == 10:
        return True
    if a == 172 and 16 <= b <= 31:
        return True
    if a == 192 and b == 168:
        return True
    return False


def check_private_lan_ips(root: Path) -> tuple[bool, str]:
    problems = []
    scanned = 0
    for path in iter_project_files(root, TEXT_SUFFIXES):
        rel = path.relative_to(root).as_posix()
        if rel == "local.properties":
            continue
        scanned += 1
        for number, line in enumerate(read_text(path).splitlines(), start=1):
            for match in IPV4_RE.finditer(line):
                octets = tuple(int(part) for part in match.groups())
                if is_private_lan_ipv4(*octets):
                    problems.append(f"{rel}:{number}: {match.group(0)}")
    if problems:
        return False, "hardcoded private LAN IP: " + "; ".join(problems[:5])
    return True, f"0 hardcoded private LAN IPs across {scanned} files"


def check_repositories(root: Path) -> tuple[bool, str]:
    settings = root / "settings.gradle.kts"
    if not settings.is_file():
        return False, "missing settings.gradle.kts"

    problems = []
    allowed_count = 0
    for path in iter_project_files(root, {".kts"}):
        if not path.name.endswith(".gradle.kts"):
            continue
        rel = path.relative_to(root).as_posix()
        cleaned = strip_c_style_comments(read_text(path))
        for number, line in enumerate(cleaned.splitlines(), start=1):
            if not line.strip():
                continue
            if HARD_FORBIDDEN_REPO_RE.search(line) or "://" in line:
                problems.append(f"{rel}:{number}: {line.strip()[:80]}")
            allowed_count += len(re.findall(r"\bgoogle\(\)|\bmavenCentral\(\)", line))

    settings_cleaned = strip_c_style_comments(read_text(settings))
    includes = set()
    for match in INCLUDE_RE.finditer(settings_cleaned):
        for value in QUOTED_RE.findall(match.group(1)):
            v = value.strip()
            if v:
                includes.add(v if v.startswith(":") else ":" + v)
    missing_includes = sorted(EXPECTED_INCLUDES - includes)
    if missing_includes:
        problems.append("settings.gradle.kts missing includes: " + ", ".join(missing_includes))

    google_count = len(re.findall(r"\bgoogle\(\)", settings_cleaned))
    central_count = len(re.findall(r"\bmavenCentral\(\)", settings_cleaned))
    if google_count < 2 or central_count < 2:
        problems.append(
            f"settings.gradle.kts must declare google() and mavenCentral() in both "
            f"pluginManagement and dependencyResolutionManagement "
            f"(found google={google_count}, mavenCentral={central_count})"
        )

    if problems:
        return False, "; ".join(problems[:5])
    return True, (
        f"only google()/mavenCentral() ({allowed_count} declarations), "
        f"includes {', '.join(sorted(includes))}"
    )


def check_sdk_levels(root: Path) -> tuple[bool, str]:
    build_file = root / "app" / "build.gradle.kts"
    if not build_file.is_file():
        return False, "missing app/build.gradle.kts"
    cleaned = strip_c_style_comments(read_text(build_file))
    mins = {int(v) for v in MIN_SDK_RE.findall(cleaned)}
    targets = {int(v) for v in TARGET_SDK_RE.findall(cleaned)}
    problems = []
    if EXPECTED_MIN_SDK not in mins:
        problems.append(f"minSdk is {sorted(mins) or 'absent'}, expected {EXPECTED_MIN_SDK}")
    if EXPECTED_TARGET_SDK not in targets:
        problems.append(f"targetSdk is {sorted(targets) or 'absent'}, expected {EXPECTED_TARGET_SDK}")
    if problems:
        return False, "; ".join(problems)
    return True, f":app minSdk={EXPECTED_MIN_SDK} targetSdk={EXPECTED_TARGET_SDK}"


def iter_main_kotlin_files(root: Path):
    for path in iter_project_files(root, {".kt"}):
        parts = path.relative_to(root).parts
        if "src" in parts and "main" in parts:
            yield path


def check_kotlin_stubs(root: Path) -> tuple[bool, str]:
    files = list(iter_main_kotlin_files(root))
    problems = []
    for path in files:
        cleaned = strip_c_style_comments(read_text(path))
        rel = path.relative_to(root).as_posix()
        for number, line in enumerate(cleaned.splitlines(), start=1):
            if STUB_RE.search(line):
                problems.append(f"{rel}:{number}: {line.strip()[:80]}")
    if problems:
        return False, "unfinished stub in production Kotlin: " + "; ".join(problems[:5])
    return True, f"{len(files)} production .kt files, 0 TODO()/not-implemented stubs"


def check_nested_comments(root: Path) -> tuple[bool, str]:
    """Detect nested `/*` inside block/KDoc comments in production Kotlin."""
    files = list(iter_main_kotlin_files(root))
    findings = []
    for path in files:
        rel = path.relative_to(root).as_posix()
        text = read_text(path)
        state = "code"  # code | line | block | string | raw | char
        depth = 0
        line = 1
        i = 0
        while i < len(text):
            ch = text[i]
            pair = text[i : i + 2]
            triple = text[i : i + 3]
            if ch == "\n":
                line += 1
                if state == "line":
                    state = "code"
                i += 1
                continue
            if state == "line":
                i += 1
            elif state == "block":
                if pair == "/*":
                    findings.append(f"{rel}:{line}: nested block comment (`/*` inside comment)")
                    depth += 1
                    i += 2
                elif pair == "*/":
                    depth -= 1
                    i += 2
                    if depth == 0:
                        state = "code"
                else:
                    i += 1
            elif state == "raw":
                if triple == '"""':
                    state = "code"
                    i += 3
                else:
                    i += 1
            elif state in ("string", "char"):
                if ch == "\\":
                    i += 2
                elif (state == "string" and ch == '"') or (state == "char" and ch == "'"):
                    state = "code"
                    i += 1
                else:
                    i += 1
            else:
                if pair == "//":
                    state = "line"
                    i += 2
                elif pair == "/*":
                    state = "block"
                    depth = 1
                    i += 2
                elif triple == '"""':
                    state = "raw"
                    i += 3
                elif ch == '"':
                    state = "string"
                    i += 1
                elif ch == "'":
                    state = "char"
                    i += 1
                else:
                    i += 1
    if findings:
        return False, "; ".join(findings[:5])
    return True, f"{len(files)} production .kt files, 0 nested block comments"


def check_required_files(root: Path) -> tuple[bool, str]:
    problems = []
    third_party = root / "THIRD_PARTY.md"
    if not third_party.is_file() or not third_party.read_text(encoding="utf-8").strip():
        problems.append("missing or empty THIRD_PARTY.md")

    catalog = root / "gradle" / "libs.versions.toml"
    if not catalog.is_file():
        problems.append("missing gradle/libs.versions.toml")
    else:
        cat_text = read_text(catalog)
        for section in ("[versions]", "[libraries]", "[plugins]"):
            if section not in cat_text:
                problems.append(f"gradle/libs.versions.toml missing {section}")

    pkg_json = root / "scripts" / "package.json"
    if not pkg_json.is_file():
        problems.append("missing scripts/package.json")
    else:
        try:
            data = json.loads(read_text(pkg_json))
            if data.get("license") != "MIT":
                problems.append(f"scripts/package.json license is {data.get('license')!r}, expected 'MIT'")
            deps = {**(data.get("dependencies") or {}), **(data.get("devDependencies") or {})}
            if "esbuild" not in deps:
                problems.append("scripts/package.json does not pin esbuild")
        except ValueError as exc:
            problems.append(f"invalid scripts/package.json: {exc}")

    if problems:
        return False, "; ".join(problems)
    return True, "THIRD_PARTY.md, gradle/libs.versions.toml, and scripts/package.json present"


def check_test_suites(root: Path) -> tuple[bool, str]:
    problems = []
    counts = []
    for rel in ("protocol/src/test", "app/src/test"):
        test_dir = root / rel
        if not test_dir.is_dir():
            problems.append(f"missing {rel}")
            continue
        kt_tests = [p for p in test_dir.rglob("*.kt") if p.is_file()]
        if not kt_tests:
            problems.append(f"{rel} has 0 .kt test files")
        else:
            counts.append(f"{rel}={len(kt_tests)}")
    if problems:
        return False, "; ".join(problems)
    return True, ", ".join(counts) + " Kotlin test file(s)"


CHECKS = (
    ("spdx-headers", check_spdx_headers),
    ("absolute-paths", check_absolute_paths),
    ("private-lan-ips", check_private_lan_ips),
    ("repositories", check_repositories),
    ("sdk-levels", check_sdk_levels),
    ("kotlin-stubs", check_kotlin_stubs),
    ("nested-comments", check_nested_comments),
    ("required-files", check_required_files),
    ("test-suites", check_test_suites),
)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="PlayOnTV (tv-app) CI quality gate")
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parent.parent,
        help="Path to tv-app root directory",
    )
    args = parser.parse_args(argv)
    root = args.root.resolve()
    if not root.is_dir():
        print(f"FAIL root: directory not found: {root}", file=sys.stderr)
        return 1

    failed = 0
    for name, fn in CHECKS:
        ok, detail = fn(root)
        status = "PASS" if ok else "FAIL"
        print(f"{status} {name}: {detail}")
        if not ok:
            failed += 1

    total = len(CHECKS)
    if failed:
        print(f"SUMMARY: {total - failed}/{total} checks passed, {failed} failed")
        return 1
    print(f"SUMMARY: {total}/{total} checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
