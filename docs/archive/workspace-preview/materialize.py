#!/usr/bin/env python3
"""Build the local-only workspace concept from a compatible runtime checkout."""
import argparse
import hashlib
import json
import shutil
import tempfile
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent
UI_FILES = (
    "index.html", "app.js", "style.css", "office-v2.js", "office-v2.css",
    "setup-v2.js", "setup-v2.css",
)
LIGHT_FEATHER = 16
DARK_FEATHER = 34
PLATE_WHITE = 247


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verify(path, expected):
    if not path.is_file():
        raise ValueError(f"Missing asset: {path}")
    if digest(path) != expected:
        raise ValueError(f"Asset hash mismatch: {path}")


def unique_object(pairs):
    result = {}

    for key, value in pairs:
        if key in result:
            raise ValueError(f"Duplicate manifest key: {key}")
        result[key] = value

    return result


def local_path(root, relative):
    path = (root / relative).resolve()

    if not path.is_relative_to(root):
        raise ValueError(f"Path escapes root: {relative}")

    return path


def smoothstep(amount):
    return amount * amount * (3 - 2 * amount)


def neutral_background(rgb):
    return min(rgb) >= 20 and max(rgb) <= 48 and max(rgb) - min(rgb) <= 6


def feather_plate(source, target, dark):
    with Image.open(source) as picture:
        plate = picture.convert("RGBA")

    width, height = plate.size
    pixels = []

    for y in range(height):
        for x in range(width):
            *rgb, alpha = plate.getpixel((x, y))
            distance = min(x, y, width - 1 - x, height - 1 - y)
            opacity = smoothstep(min(1, distance / LIGHT_FEATHER))

            if dark and neutral_background(rgb):
                opacity *= min(1, distance / DARK_FEATHER)

            if not dark:
                rgb = [min(255, round(channel * 255 / PLATE_WHITE)) for channel in rgb]

            pixels.append((*rgb, round(alpha * opacity)))

    plate.putdata(pixels)
    plate.save(target, format="WEBP", lossless=True, method=6)


def materialize(runtime, output):
    manifest = json.loads((ROOT / "asset-lock.json").read_text(),
                          object_pairs_hook=unique_object)
    records = manifest["files"]

    if output.exists():
        raise ValueError("Output already exists; choose a new directory.")

    sources = set()

    for relative, record in records.items():
        source = local_path(runtime, record["source"])
        if source in sources:
            raise ValueError(f"Duplicate source: {record['source']}")
        sources.add(source)
        verify(source, record.get("sourceSha256", record["sha256"]))

    output.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix=".workspace-preview-", dir=output.parent) as temp:
        staging = Path(temp).resolve() / "preview"
        staging.mkdir()

        for relative in UI_FILES:
            shutil.copyfile(ROOT / relative, staging / relative)

        for relative, record in records.items():
            source = local_path(runtime, record["source"])
            target = local_path(staging, relative)
            target.parent.mkdir(parents=True, exist_ok=True)
            transform = record.get("transform")

            if transform in {"light-matte", "dark-matte"}:
                feather_plate(source, target, transform == "dark-matte")
            elif transform is None:
                shutil.copyfile(source, target)
            else:
                raise ValueError(f"Unknown transform: {transform}")

            verify(target, record["sha256"])
            if target.stat().st_size != record["bytes"]:
                raise ValueError(f"Asset size mismatch: {relative}")

        staging.rename(output)

    print(f"Verified {len(records)} assets. Open {output / 'index.html'}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime", type=Path, required=True,
                        help="Compatible desktop frontend directory")
    parser.add_argument("--output", type=Path, default=ROOT / "preview")
    args = parser.parse_args()

    try:
        materialize(args.runtime.resolve(), args.output.resolve())
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
