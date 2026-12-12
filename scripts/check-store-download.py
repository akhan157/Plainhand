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
    changed = files.symmetric_difference(candidate.namelist())
    for name in files.intersection(candidate.namelist()) - {"manifest.json"}:
        if store.read(name) != candidate.read(name):
            changed.add(name)
    # Chrome adds the public key and update URL. App-only releases bump the
    # manifest version even when the extension runtime is identical.
    for key in published.keys() | expected.keys():
        if key not in {"version", "key", "update_url"} and published.get(key) != expected.get(key):
            changed.add("manifest.json")
    return {
        "published": published["version"],
        "candidate": expected["version"],
        "localPairingPresent": pairing,
        "differentFiles": sorted(changed),
    }


if __name__ == "__main__":
    with public_package() as store, ZipFile(sys.argv[1]) as candidate:
        result = compare(store, candidate)
    print(json.dumps(result, indent=2))
    if os.getenv("GITHUB_STEP_SUMMARY"):
        with Path(os.environ["GITHUB_STEP_SUMMARY"]).open("a") as summary:
            print("### Public Chrome download\n\n```json", file=summary)
            print(json.dumps(result, indent=2), file=summary)
            print("```", file=summary)
    if result["differentFiles"] or not result["localPairingPresent"]:
        sys.exit("The public Chrome download differs from the tested extension.")
