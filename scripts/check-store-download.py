"""Compare Google's public Chrome download with the local package without running it."""
import io
import json
import os
from pathlib import Path
import subprocess
import sys
from urllib.parse import urlencode
from zipfile import ZipFile


def public_package():
    query = urlencode({
        "response": "redirect",
        "prodversion": "145.0.0.0",
        "acceptformat": "crx3",
        "x": "id=kafecnhjgmknlkcjebangjmbldhokpab&uc",
    })
    data = subprocess.check_output([
        "curl", "--proto", "=https", "--fail", "--silent", "--show-error",
        "--location", "--max-time", "45", "--max-filesize", "10485760",
        "https://clients2.google.com/service/update2/crx?" + query,
    ])
    if not data.startswith(b"Cr24\x03\0\0\0"):
        raise ValueError("Google did not return a Chrome extension package")
    # ZipFile accounts for the signed CRX header before the ZIP data.
    return ZipFile(io.BytesIO(data))


def compare(store, candidate):
    published = json.loads(store.read("manifest.json"))
    expected = json.loads(candidate.read("manifest.json"))
    pairing = ("http://127.0.0.1/*" in published.get("host_permissions", [])
               and b"connect-local" in store.read("popup/popup.js"))
    files = {f for f in store.namelist() if not f.startswith("_metadata/")}
    packaged = {f for f in candidate.namelist() if not f.endswith("/") and f not in {"icon.svg", "README.md"}}
    changed = files.symmetric_difference(packaged)
    for name in files.intersection(packaged) - {"manifest.json"}:
        if store.read(name) != candidate.read(name):
            changed.add(name)
    # Chrome adds the public key and update URL. A version-only change needs no upload.
    for key in published.keys() | expected.keys():
        if key not in {"version", "key", "update_url"} and published.get(key) != expected.get(key):
            changed.add("manifest.json")
    return {
        "published": published["version"],
        "candidate": expected["version"],
        "localPairingPresent": pairing,
        "differentFiles": sorted(changed),
    }


def baseline_matches(store):
    root = Path(__file__).resolve().parents[1]
    pin = json.loads((root / "tests/extension-baseline.json").read_text())
    commit = pin["commit"]
    if len(commit) != 40 or any(c not in "0123456789abcdef" for c in commit):
        raise ValueError("Invalid extension baseline commit")
    archive = subprocess.check_output(["git", "archive", "--format=zip", commit + ":extension"], cwd=root)
    with ZipFile(io.BytesIO(archive)) as baseline:
        diff = compare(store, baseline)
    return diff["published"] == pin["version"] == diff["candidate"] and not diff["differentFiles"]


if __name__ == "__main__":
    with public_package() as store, ZipFile(sys.argv[1]) as candidate:
        result = compare(store, candidate)
        if "--verify-baseline" in sys.argv:
            result["testedBaselineMatchesStore"] = baseline_matches(store)
        result["extensionUpdateNeeded"] = bool(result["differentFiles"])
    print(json.dumps(result, indent=2))
    if os.getenv("GITHUB_STEP_SUMMARY"):
        with Path(os.environ["GITHUB_STEP_SUMMARY"]).open("a") as summary:
            print("### Public Chrome download\n\n```json", file=summary)
            print(json.dumps(result, indent=2), file=summary)
            print("```", file=summary)
    if result.get("testedBaselineMatchesStore") is False:
        sys.exit("Google serves a different build. Review and refresh the tested baseline.")
    if not result["localPairingPresent"] or (result["differentFiles"] and "--verify-baseline" not in sys.argv):
        sys.exit("The public Chrome download differs from the tested extension.")
