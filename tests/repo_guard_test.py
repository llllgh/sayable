"""Exercise actual Git hooks in a disposable repository; never contact a remote service."""
from pathlib import Path
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class RepositoryGuard(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "work"
        self.root.mkdir()
        self.env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1",
                    "GIT_AUTHOR_NAME": "Guard test", "GIT_AUTHOR_EMAIL": "test@example.invalid",
                    "GIT_COMMITTER_NAME": "Guard test", "GIT_COMMITTER_EMAIL": "test@example.invalid"}
        self.value = secrets.token_urlsafe(30)
        self.cmd("git", "init", "-q")
        self.cmd("git", "init", "--bare", "-q", "../remote.git")
        for n in [".gitleaks.toml", "scripts/repo-guard.py", "scripts/install-hooks.py"]:
            p = self.root / n
            p.parent.mkdir(exist_ok=True)
            shutil.copyfile(ROOT / n, p)
        self.cmd("git", "add", ".")
        self.cmd("git", "commit", "-qm", "fixture")

    def cmd(self, *args, reject=None, env=None):
        r = subprocess.run(args, cwd=self.root, env=env or self.env, capture_output=True, text=True)
        out = r.stdout + r.stderr
        self.assertNotIn(self.value, out)
        if reject is None:
            self.assertEqual(r.returncode, 0, out)
        else:
            self.assertNotEqual(r.returncode, 0)
            self.assertIn(reject, out)

    def install(self):
        self.cmd(sys.executable, "scripts/install-hooks.py")

    def staged(self, name, content):
        p = self.root / name
        p.parent.mkdir(exist_ok=True)
        p.write_text(content)
        self.cmd("git", "add", "-f", "--", name)

    def test_staged_content_not_worktree_and_local_opaque_key(self):
        self.install()
        (self.root / ".env").write_text("ARK_API_KEY=" + self.value)
        self.staged("note.txt", self.value)
        (self.root / "note.txt").write_text("safe working copy")
        self.cmd("git", "commit", "-qm", "blocked", reject="matches a local credential")
        self.cmd("git", "add", "note.txt")
        (self.root / "note.txt").write_text(self.value)
        self.cmd("git", "commit", "-qm", "safe index")

    def test_unknown_provider_key_and_missing_scanner(self):
        self.install()
        self.staged("client.js", 'const secret = "AIza' + secrets.token_urlsafe(30)[:35] + '";')
        self.cmd("git", "commit", "-qm", "blocked", reject="possible secret")
        only_git = self.root / "bin"
        only_git.mkdir()
        (only_git / "git").symlink_to(shutil.which("git"))
        self.cmd(sys.executable, "scripts/repo-guard.py", "staged",
                 env={**self.env, "PATH": str(only_git)}, reject="gitleaks is required")

    def test_force_add_env_example_and_report(self):
        self.install()
        for name, value, error in [(".env", "empty", "private file"), (".env.example", "ARK_API_KEY=x", "must be empty"),
                                   ("docs/some-report/README.md", "result", "generated output"),
                                   (".uploads/reading.txt", "private reading", "generated output"),
                                   ("public/fonts/inter-latin-wght-normal.woff2", "wrong font", "unapproved binary")]:
            (self.root / name).parent.mkdir(parents=True, exist_ok=True)
            self.staged(name, value)
            self.cmd("git", "commit", "-qm", "blocked", reject=error)
            self.cmd("git", "rm", "-qf", "--", name)

    def test_push_rejects_deleted_secret_in_an_ancestor(self):
        # Construct a legacy fixture before installing guards. Only dry-run to a local bare repo.
        self.staged("config.txt", "ARK_API_KEY=" + self.value)
        self.cmd("git", "commit", "-qm", "old assignment")
        self.cmd("git", "rm", "-q", "config.txt")
        self.cmd("git", "commit", "-qm", "later removal")
        self.install()
        self.cmd("git", "push", "--dry-run", "../remote.git", "HEAD:refs/heads/check", reject="possible secret")

    def test_clean_push_dry_run(self):
        self.install()
        self.cmd("git", "push", "--dry-run", "../remote.git", "HEAD:refs/heads/check")


if __name__ == "__main__":
    unittest.main()
