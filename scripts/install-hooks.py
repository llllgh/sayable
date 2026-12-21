"""Install repository checks without replacing existing company/user hooks."""
import os
from pathlib import Path
import subprocess as sp

if not Path(".git").exists():
    raise SystemExit(0)  # Source export, not a Git checkout.

def git(*args):
    return sp.check_output(["git", *args], text=True).strip()

common = Path(git("rev-parse", "--path-format=absolute", "--git-common-dir"))
hooks = common / "hooks"
configured = sp.run(["git", "config", "--path", "--get", "core.hooksPath"], capture_output=True, text=True)
if configured.returncode == 0:
    active = Path(configured.stdout.strip()).resolve()
    if active != hooks.resolve():
        # The managed ByteSec hooks explicitly call .git/hooks/{pre-commit,pre-push}.
        def forwards(stage, signature):
            p = active / stage
            return p.is_file() and signature in p.read_text(errors="replace")
        if not (Path(".git").is_dir() and forwards("pre-commit", ".git/hooks/pre-commit") and
                forwards("pre-push", "chain_local_hook") and forwards("utils", ".git/hooks/$local_stage")):
            raise SystemExit("Existing hooksPath has no verified forwarding route. Chain both repo-guard checks in the existing hooks; they have not been replaced.")
hooks.mkdir(exist_ok=True)
scripts = {"pre-commit": "staged", "pre-push": "pre-push"}
bodies = {hooks / hook: '#!/bin/sh\n# Locue repository guard\nset -eu\ncd "$(git rev-parse --show-toplevel)"\nexec python3 scripts/repo-guard.py ' + mode + '\n' for hook, mode in scripts.items()}
for target, body in bodies.items():
    if target.is_symlink() or (target.exists() and target.read_text(errors="replace") != body):
        raise SystemExit("Existing hook requires manual chaining; not overwritten: " + target.name)
for target, body in bodies.items():
    target.write_text(body)
    os.chmod(target, 0o755)
print("Installed local pre-commit and pre-push guards; existing hooksPath unchanged.")
