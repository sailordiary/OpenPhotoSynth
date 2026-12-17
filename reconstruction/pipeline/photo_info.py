"""Allowlisted camera settings. Never serialize arbitrary EXIF values or maker notes."""

import math
from datetime import datetime
from functools import lru_cache

from PIL import ExifTags, Image


def camera_settings(image):
    try:
        tags = image.getexif()
        capture = tags.get_ifd(ExifTags.IFD.Exif)
    except OSError, ValueError, TypeError, KeyError, SyntaxError, IndexError, OverflowError:
        return {}

    fields = {}
    for key, tag in (("make", 271), ("model", 272), ("lens", 42036)):
        value = capture.get(tag, tags.get(tag))
        if isinstance(value, str):
            text = " ".join(value.replace("\x00", " ").split())[:160]
            if text:
                fields[key] = text

    date = capture.get(36867, tags.get(36867))
    if isinstance(date, str):
        try:
            fields["capturedAt"] = datetime.strptime(
                date.strip(" \x00"), "%Y:%m:%d %H:%M:%S"
            ).isoformat()
        except ValueError:
            pass

    for key, tag in (
        ("exposure", 33434),
        ("aperture", 33437),
        ("iso", 34855),
        ("exposureBias", 37380),
        ("focalLength", 37386),
        ("focal35", 41989),
        ("flash", 37385),
        ("whiteBalance", 41987),
        ("metering", 37383),
        ("program", 34850),
    ):
        value = capture.get(tag, tags.get(tag))
        if isinstance(value, tuple) and value:
            value = value[0]
        try:
            number = float(value)
        except ArithmeticError, ValueError, TypeError:
            continue
        if not math.isfinite(number) or abs(number) > 1e8:
            continue
        if key in ("exposure", "aperture", "iso", "focalLength", "focal35") and number <= 0:
            continue
        fields[key] = int(number) if number.is_integer() else number
    return fields


@lru_cache(maxsize=8192)
def legacy_info(path):
    # Previous imports kept only calibration data. Read the header without decoding pixels.
    try:
        with Image.open(path) as image:
            return {"bytes": path.stat().st_size, "exif": camera_settings(image)}
    except OSError, ValueError:
        return {}
