"""Compare supplied PNG screenshots without launching or rendering agent code."""
from base64 import b64decode
from io import BytesIO
from struct import unpack
import binascii

from . import schema

PIXELS = 4_000_000
PNG_LIMIT = 1_200_000


def png(raw):
    schema.string(raw, "PNG base64", PNG_LIMIT)
    try:
        data = b64decode(raw, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("Invalid PNG base64") from exc
    if len(data) < 33 or not data.startswith(b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR"):
        raise ValueError("Screenshot must be PNG")
    w, h = unpack(">II", data[16:24])
    if not w or not h or w * h > PIXELS:
        raise ValueError("PNG exceeds the 4 megapixel limit")
    return data


def compare(actual, reference, tolerance):
    try:
        from PIL import Image, ImageChops
    except ImportError as exc:
        raise ValueError("Screenshot comparison requires Pillow") from exc

    def load(raw):
        try:
            with Image.open(BytesIO(png(raw)), formats=["PNG"]) as image:
                if getattr(image, "n_frames", 1) != 1:
                    raise ValueError("Screenshot must be single-frame")
                with image.convert("RGBA") as rgba:
                    with Image.new("RGBA", rgba.size, "white") as white:
                        # Compare visible pixels, not RGB values hidden under transparency.
                        return Image.alpha_composite(white, rgba).convert("RGB")
        except (OSError, SyntaxError) as exc:
            raise ValueError("Invalid PNG screenshot") from exc

    with load(actual) as a, load(reference) as b:
        if a.size != b.size:
            return dict(score=0.0, reason=f"Screenshot dimensions differ: {a.size} vs {b.size}")
        with ImageChops.difference(a, b) as diff:
            r, g, b = diff.split()
            with r, g, b, ImageChops.lighter(r, g) as rg, ImageChops.lighter(rg, b) as largest:
                differing = sum(largest.histogram()[tolerance + 1:])
        total = a.width * a.height
        return dict(score=(total - differing) / total, reason=f"{differing}/{total} pixels differ (tolerance {tolerance})")
