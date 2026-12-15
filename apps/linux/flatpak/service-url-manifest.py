#!/usr/bin/env python3
import json
import os
import sys
from pathlib import Path

ANCHOR = '        npm_config_offline: "true"\n'


def fail(message):
    sys.exit(f"service-url-manifest.py: {message}")


def main():
    if len(sys.argv) != 2:
        fail("usage: service-url-manifest.py <manifest>")
    manifest_path = Path(sys.argv[1])

    url = os.environ.get("STORAGE_SERVICE_URL", "").strip()
    if not url:
        return
    if "\n" in url or "\r" in url:
        fail("STORAGE_SERVICE_URL must not contain a newline")

    text = manifest_path.read_text()
    if text.count(ANCHOR) != 1:
        fail("expected exactly one npm_config_offline line in the Flatpak manifest")

    setting = f"        VITE_STORAGE_SERVICE_URL: {json.dumps(url)}\n"
    manifest_path.write_text(text.replace(ANCHOR, ANCHOR + setting))


main()
