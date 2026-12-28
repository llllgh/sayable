"""Verify the installed payload against Vite output and Capacitor's Android assets."""
from pathlib import Path
import sys
from zipfile import ZipFile


def compare(zipfile, directory, prefix, *, additional=()):
    expected = {path.relative_to(directory).as_posix(): path
                for path in directory.rglob("*") if path.is_file()}
    packaged = {name[len(prefix):] for name in zipfile.namelist()
                if name.startswith(prefix) and not name.endswith("/")}
    errors = [f"missing or stale: {prefix}{name}" for name, path in expected.items()
              if name not in packaged or zipfile.read(prefix + name) != path.read_bytes()]
    errors.extend(f"unexpected: {prefix}{name}" for name in sorted(packaged - expected.keys() - set(additional)))
    if errors:
        raise SystemExit("\n".join(errors))
    return len(expected)


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1]
    web = root / "www"
    native = root / "android/app/src/main/assets"
    if not (web / "index.html").is_file() or not (native / "capacitor.plugins.json").is_file():
        raise SystemExit("Run the web build and cap sync android first.")
    with ZipFile(sys.argv[1]) as apk:
        count = compare(apk, web, "assets/public/", additional=("cordova.js", "cordova_plugins.js"))
        # AGP and Capacitor also package their own assets (e.g. dexopt profiles).
        # Verify every file supplied by the app or cap sync, including Cordova stubs.
        for path in native.rglob("*"):
            if path.is_file():
                name = "assets/" + path.relative_to(native).as_posix()
                if name not in apk.namelist() or apk.read(name) != path.read_bytes():
                    raise SystemExit(f"missing or stale: {name}")
    print(f"APK verified: all {count} web files and all synchronized Android assets match.")
