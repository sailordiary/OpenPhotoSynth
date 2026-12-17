"""Keep original files local, separate from normalized solver and export images."""

import hashlib
import math
import os
import shutil
import tempfile
from pathlib import Path

import cv2
from PIL import Image, ImageOps

from .photo_info import camera_settings

NATIVE = {"JPEG": "jpg", "PNG": "png", "WEBP": "webp", "AVIF": "avif", "BMP": "bmp", "GIF": "gif"}

VIDEO = {".mp4", ".mov", ".m4v", ".avi", ".mkv", ".webm", ".mpeg", ".mpg", ".mts"}


def frames(path: Path):
    # Sampling by timestamp rather than decoded frame number also handles variable fps.
    cap = cv2.VideoCapture(str(path), cv2.CAP_FFMPEG)
    previous = None
    target_time = 0
    frame = 0
    fps = cap.get(cv2.CAP_PROP_FPS)
    fps = fps if math.isfinite(fps) and 0 < fps <= 500 else 30.0
    try:
        while cap.grab():
            frame += 1
            ms = cap.get(cv2.CAP_PROP_POS_MSEC) or 1000 * (frame - 1) / fps
            if ms < target_time:
                continue
            ok, bgr = cap.retrieve()
            if not ok:
                break
            gray = cv2.cvtColor(
                cv2.resize(bgr, (160, 96), interpolation=cv2.INTER_AREA),
                cv2.COLOR_BGR2GRAY,
            )
            if previous is not None and float(cv2.absdiff(previous, gray).mean()) < 3.0:
                continue
            if float(cv2.Laplacian(gray, cv2.CV_32F).var()) < 6.0:
                continue
            previous = gray
            target_time = ms + 240
            yield round(ms), Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
    finally:
        cap.release()


def atomic_jpeg(im, path, quality, exif=b""):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
        try:
            im.save(out, "JPEG", quality=quality, subsampling=0 if quality >= 95 else 2, exif=exif)
            os.replace(out.name, path)
        finally:
            Path(out.name).unlink(missing_ok=True)


def store_image(folder: Path, image: Image.Image, name: str, settings=None):
    if min(image.size) < 16 or image.width * image.height > 125_000_000:
        raise ValueError("图像尺寸超出范围")
    rgb = image.convert("RGB")
    digest = hashlib.sha256(f"{rgb.size}".encode())
    digest.update(rgb.tobytes())
    key = digest.hexdigest()[:32]
    dst = folder / f"{key}.jpg"
    thumb = folder / f"{key}-thumb.jpg"
    if not dst.exists():
        # Keep only the focal length for SfM. Never carry over GPS, serial, or orientation.
        focal = (settings or {}).get("focal35")
        calibration = Image.Exif()
        if isinstance(focal, int) and 0 < focal <= 65535:
            calibration[41989] = focal
        atomic_jpeg(rgb, dst, 97, calibration.tobytes() if calibration else b"")
    if not thumb.exists():
        rgb.thumbnail((480, 360))
        atomic_jpeg(rgb, thumb, 85)
    return dict(
        id=key,
        name=name,
        exif=settings or {},
        width=image.width,
        height=image.height,
        thumb=f"/api/projects/{folder.parent.name}/input/{thumb.name}",
    )


def ingest(folder: Path, name, stream):
    name = Path(name or "photo").name
    ext = Path(name).suffix.lower()
    if ext not in VIDEO:
        with Image.open(stream) as raw:
            settings = camera_settings(raw)
            image = ImageOps.exif_transpose(raw)
            asset = store_image(folder, image, name, settings)
            extension = NATIVE.get(raw.format)
            # Browser-native images keep their exact bytes, including the EXIF orientation.
            # TIFF and other unsupported formats use a lossless full-size display copy.
            filename = (
                f"{asset['id']}-original.{extension}" if extension else f"{asset['id']}-full.png"
            )
            dst = folder / filename
            if not dst.exists():
                with tempfile.NamedTemporaryFile(dir=folder, delete=False) as out:
                    try:
                        if extension:
                            stream.seek(0)
                            shutil.copyfileobj(stream, out)
                        else:
                            image.convert("RGBA" if image.has_transparency_data else "RGB").save(
                                out, "PNG"
                            )
                        out.flush()
                        os.replace(out.name, dst)
                    finally:
                        Path(out.name).unlink(missing_ok=True)
            asset.update(
                display=filename,
                format=raw.format if extension else "PNG",
                bytes=dst.stat().st_size,
            )
            return [asset]

    with tempfile.NamedTemporaryFile(dir=folder, suffix=ext) as tmp:
        shutil.copyfileobj(stream, tmp)
        tmp.flush()
        result = [
            store_image(folder, im, f"{name} · {ms / 1000:.2f}s")
            for ms, im in frames(Path(tmp.name))
        ]
        if not result:
            raise ValueError("未能提取清晰的视频帧")
        return result
