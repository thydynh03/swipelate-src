"""Validate captures and encode opaque PNGs as 24-bit RGB (requires Pillow).

No cropping, resizing, overlays or pixel changes.
"""

from pathlib import Path

from PIL import Image


ROOT = Path(__file__).resolve().parent
NAMES = (
    "01-welcome", "02-translate", "03-offline", "04-web-reader",
    "05-selected-text", "06-photo-ocr",
)


def main():
    for locale in ("vi", "en-US"):
        for field, limit in (("title", 30), ("short-description", 80), ("full-description", 4000)):
            value = (ROOT / locale / f"{field}.txt").read_text(encoding="utf-8").strip()
            if not 0 < len(value) <= limit:
                raise ValueError(f"{locale}/{field}: {len(value)} characters exceeds {limit}")
            print(f"{locale}/{field}: {len(value)}/{limit}")

    # Check the whole set first, so partial capture runs fail clearly.
    captures = []
    for locale in ("vi", "en"):
        directory = ROOT / "screenshots" / locale
        expected = {directory / f"{name}.png" for name in NAMES}
        if set(directory.glob("*.png")) != expected:
            raise ValueError(f"Expected exactly six named captures in {directory}")
        for path in sorted(expected):
            with Image.open(path) as source:
                if source.size != (1080, 1920):
                    raise ValueError(f"Unexpected dimensions: {path}: {source.size}")
                if source.mode not in ("RGB", "RGBA"):
                    raise ValueError(f"Unexpected PNG mode: {path}: {source.mode}")
                if source.mode == "RGBA" and source.getextrema()[3] != (255, 255):
                    raise ValueError(f"Capture contains transparency: {path}")
                captures.append((path, source.convert("RGB")))
    for path, rgb in captures:
        rgb.save(path, format="PNG", optimize=True)
        print(f"{path.relative_to(ROOT)}: 1080x1920 RGB")
        rgb.close()


if __name__ == "__main__":
    main()
