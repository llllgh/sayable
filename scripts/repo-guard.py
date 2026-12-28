"""Check the Git index or every tree reachable from the refs actually being pushed."""
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tempfile


def git(*args):
    return subprocess.check_output(["git", *args])


def stop(message):
    raise SystemExit("Repository guard: " + message)


def secret_name(name):
    return re.search(r"API_?KEY|PASSWORD|TOKEN|SECRET|PRIVATE_KEY|ACCESS_KEY|SPEECH_KEY", name, re.I)


def env_values():
    # Never execute the local config or print a value.
    values = set()
    candidates = [Path(".env"), *Path(".").glob(".env.*")]
    for p in candidates:
        if p.name == ".env.example" or not p.is_file():
            continue
        for line in p.read_text().splitlines():
            m = re.match(r"^\s*(?:#\s*)?(?:export\s+)?(\w+)\s*=\s*(.*)$", line)
            if m and secret_name(m[1]):
                v = m[2].split(" #", 1)[0].strip().strip("\"'")
                if v and not v.startswith("$"):
                    values.add(v.encode())
    return values


DOCS = {"docs/PRD.md", "docs/ENGINEERING.md", "docs/DESIGN.md"}
LEGACY_DOCS = {"docs/MVP-TODO.md", "docs/LEARNING-FEEDBACK-PRD.md", "docs/LEVEL4-ROLEPLAY-DESIGN.md"}
PRIVATE = re.compile(r"(^|/)(\.env($|[.-])|id_(rsa|ecdsa|ed25519)$|local\.properties$|google-services\.json$|service[-_]?account.*\.json$)|\.(key|pem|p12|pfx|jks|keystore|mobileprovision|der)$", re.I)
EXPORT = re.compile(r"(^|/)(artifacts|screenshots|\.screenshots|test-results|playwright-report|\.locue-weekly|__pycache__|node_modules|www|provider-study[^/]*)/|\.(wav|mp[34]|mov|webm|apk|aab|zip|tar|gz|7z|log|pyc)$|(?:^|/)[^/]*(?:results|responses|benchmark-output)\.(?:jsonl?|csv)$", re.I)
LOCAL_DATA = re.compile(r"(^|/)(\.uploads|blob-report|\.trae-html-share-packages)/|\.(?:sqlite3?|db-wal|db-shm)$|-(?:actual|diff)\.png$", re.I)
ICON = re.compile(r"^(?:public/icon-(?:192|512|maskable-512)\.png|android/app/src/main/res/(?:mipmap-[^/]+/ic_launcher(?:_foreground|_round)?|drawable(?:-[^/]+)?/splash)\.png)$")
WRAPPER = "android/gradle/wrapper/gradle-wrapper.jar"
DESIGN_FIXTURE = re.compile(r"^tests/design-goldens/darwin/(?:import|home|profile|paragraph|preferences|confirm|service)\.png$")
INTER_FONT = "public/fonts/inter-latin-wght-normal.woff2"
INTER_SHA = "f052ee44c3728dfd23aba8a4567150bc314d23903026fbb6ad089422c2df56af"
WRAPPER_SHA = "7d3a4ac4de1c32b59bc6a4eb8ecb8e612ccd0cf1ae1e99f66902da64df296172"


def read_objects(blobs):
    # Pipe the object list from disk rather than buffering every source version in RAM.
    with tempfile.TemporaryFile() as ids:
        ids.write("".join(x + "\n" for x in blobs).encode())
        ids.seek(0)
        with subprocess.Popen(["git", "cat-file", "--batch"], stdin=ids, stdout=subprocess.PIPE) as proc:
            try:
                for oid in blobs:
                    actual, kind, size = proc.stdout.readline().split()
                    if actual.decode() != oid or kind != b"blob" or int(size) > 16 * 1024 * 1024:
                        stop("unexpected or oversized Git object: " + oid)
                    data = proc.stdout.read(int(size))
                    if len(data) != int(size) or proc.stdout.read(1) != b"\n":
                        stop("incomplete Git object")
                    yield oid, data
            finally:
                proc.stdout.close()
            if proc.wait():
                stop("could not read Git objects")


def scan(mode, refs):
    if not shutil.which("gitleaks"):
        stop("gitleaks is required. Install it before committing or pushing.")
    trees = {}
    if mode == "staged":
        # write-tree uses the index (including partial staging), not the working files.
        trees[git("write-tree").strip().decode()] = True
    else:
        revisions = ["--all"] if mode == "audit" else refs
        if not revisions:
            stop("missing revision")
        for tree in git("log", "--format=%T", *revisions).decode().splitlines():
            trees[tree] = False
        for rev in refs:
            trees[git("rev-parse", "--verify", rev + "^{tree}").decode().strip()] = True
    blobs = {}
    for tree, tip in trees.items():
        for row in git("ls-tree", "-rz", tree).split(b"\0"):
            if not row:
                continue
            meta, raw = row.split(b"\t", 1)
            perm, typ, oid = meta.decode().split()
            name = os.fsdecode(raw)
            if perm not in {"100755", "100644"}:
                stop("unexpected symlink, submodule or file mode: " + name)
            if name != ".env.example" and PRIVATE.search(name):
                stop("private file: " + name)
            unknown_doc = name.startswith("docs/") and name not in DOCS and (tip or name not in LEGACY_DOCS)
            if mode != "audit" and (EXPORT.search(name) or LOCAL_DATA.search(name) or unknown_doc):
                stop("generated output or unmaintained document: " + name)
            blobs.setdefault(oid, set()).add(name)

    known = env_values()
    with tempfile.TemporaryDirectory(prefix="locue-guard-") as folder:
        base = Path(folder)
        content = base / "snapshots"
        content.mkdir()
        if mode != "staged":
            messages = git("log", "--format=%B", *revisions)
            tags = git("for-each-ref", "--format=%(objectname)", "refs/tags").decode().splitlines() if mode == "audit" else refs
            for rev in tags:
                if git("cat-file", "-t", rev).strip() == b"tag":
                    messages += b"\n" + git("cat-file", "-p", rev)
            if any(value in messages for value in known):
                stop("commit or tag message matches a local credential")
            (content / "git-messages.txt").write_bytes(messages)
        for oid, data in read_objects(blobs):
            names = blobs[oid]
            label = min(names)
            if any(v in data for v in known):
                stop("matches a local credential: " + label)
            for name in names:
                if name == ".env.example":
                    for line in data.decode().splitlines():
                        m = re.match(r"^\s*(?:export\s+)?(\w+)\s*=\s*(.*)$", line)
                        if m and secret_name(m[1]) and m[2].strip().strip("\"'"):
                            stop("secret field must be empty: " + name)
                try:
                    data.decode("utf-8")
                    binary = b"\0" in data
                except UnicodeDecodeError:
                    binary = True
                if mode != "audit" and (binary or name.lower().endswith((".png",".jar",".woff2"))):
                    if ICON.fullmatch(name) and data.startswith(b"\x89PNG\r\n\x1a\n"):
                        pass
                    elif DESIGN_FIXTURE.fullmatch(name) and data.startswith(b"\x89PNG\r\n\x1a\n") and data[16:24] == (390).to_bytes(4,"big") + (844).to_bytes(4,"big"):
                        pass  # Only the seven synthetic mobile fixtures; all device captures stay local.
                    elif name == WRAPPER and hashlib.sha256(data).hexdigest() == WRAPPER_SHA:
                        pass
                    elif name == INTER_FONT and hashlib.sha256(data).hexdigest() == INTER_SHA:
                        pass  # Bundled reading font, licensed in public/credits/inter.txt.
                    else:
                        stop("unapproved binary: " + name)
            # A private temporary directory contains only Git blobs, never the actual .env.
            dest = content / oid / PurePosixPath(label).name
            dest.parent.mkdir()
            dest.write_bytes(data)

        config = base / "policy.toml"
        config.write_bytes(git("show", ":.gitleaks.toml") if mode == "staged" else Path(".gitleaks.toml").read_bytes())
        report = base / "findings.json"
        rc = subprocess.run(["gitleaks", "dir", str(content), "--config", str(config),
                             "--no-banner", "--redact=100", "--ignore-gitleaks-allow", "--gitleaks-ignore-path", os.devnull,
                             "--max-archive-depth=2", "--max-decode-depth=3", "--report-format=json",
                             "--report-path", str(report)], capture_output=True).returncode
        if rc:
            if report.exists():
                for item in json.loads(report.read_text()) or []:
                    path = Path(item["File"])
                    match = next((x for x in path.parts if x in blobs), None)
                    label = min(blobs[match]) if match else path.name
                    print(f"{label}:{item['StartLine']} ({item['RuleID']})", file=sys.stderr)
            stop("scan failed or a possible secret was found; nothing was printed in plaintext.")
    print(f"Repository guard OK: {len(trees)} trees, {len(blobs)} complete file versions.")


if __name__ == "__main__":
    os.chdir(os.fsdecode(git("rev-parse", "--show-toplevel").strip()))
    mode, *refs = sys.argv[1:]
    if mode == "pre-push":
        refs = []
        for line in sys.stdin:
            local, oid, remote, previous = line.split()
            if set(oid) == {"0"}:
                continue
            if local.startswith("refs/heads/local-archive/") or not re.fullmatch("[a-fA-F0-9]{40,64}", oid):
                stop("local archive or invalid push ref")
            refs.append(oid)
        if not refs:
            sys.exit(0)
        mode = "history"
    if mode not in {"staged", "history", "audit"}:
        stop("expected staged, pre-push, history REV, or audit")
    scan(mode, refs)
