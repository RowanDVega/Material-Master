"""File storage on the NAS: photos (with thumbnails, HEIC accepted) and task videos."""
import io
import shutil
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from PIL import Image, ImageOps, UnidentifiedImageError

from ..errors import invalid

try:
    from pillow_heif import register_heif_opener
    register_heif_opener()
except ImportError:  # HEIC stays unsupported if the optional codec is missing
    pass

PHOTO_TYPES = {"JPEG": ("jpg", "image/jpeg"), "PNG": ("png", "image/png"), "WEBP": ("webp", "image/webp"),
               "HEIF": ("heic", "image/heic"), "GIF": ("gif", "image/gif")}
VIDEO_TYPES = {".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".m4v": "video/mp4",
               ".mkv": "video/x-matroska", ".avi": "video/x-msvideo"}
MAX_PHOTO_BYTES = 20 * 1024 * 1024
MAX_PIXELS = 80_000_000
THUMB_SIZE = 640


def _new_key(ext: str) -> str:
    today = datetime.now(timezone.utc)
    return f"{today:%Y/%m}/{uuid4().hex}.{ext}"


def thumb_path(root: Path, key: str) -> Path | None:
    base = key.rsplit(".", 1)[0]
    for suffix in (".thumb.jpg", ".thumb.png"):
        path = root / (base + suffix)
        if path.is_file():
            return path
    return None


def save_photo(root: Path, data: bytes) -> dict:
    if len(data) > MAX_PHOTO_BYTES:
        raise invalid("图片不能超过 20 MB。")
    try:
        with Image.open(io.BytesIO(data)) as image:
            kind = image.format
            if kind not in PHOTO_TYPES:
                raise invalid("只支持 JPEG、PNG、WebP、HEIC 或 GIF 图片。")
            if image.width * image.height > MAX_PIXELS:
                raise invalid("图片像素过大。")
            ext, mime = PHOTO_TYPES[kind]
            key = _new_key(ext)
            target = root / key
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            thumb = ImageOps.exif_transpose(image).convert("RGB")
            thumb.thumbnail((THUMB_SIZE, THUMB_SIZE))
            thumb.save(root / (key.rsplit(".", 1)[0] + ".thumb.jpg"), "JPEG", quality=82)
    except (UnidentifiedImageError, OSError):
        raise invalid("无法识别的图片文件。") from None
    return {"storage_key": key, "mime": mime, "size": len(data), "has_thumb": True}


def save_video(root: Path, filename: str, stream) -> dict:
    ext = Path(filename or "").suffix.lower()
    if ext not in VIDEO_TYPES:
        raise invalid("视频只支持 mp4、mov、webm、m4v、mkv、avi。")
    key = _new_key(ext.lstrip("."))
    target = root / key
    target.parent.mkdir(parents=True, exist_ok=True)
    partial = target.with_suffix(target.suffix + ".part")
    with partial.open("wb") as out:
        shutil.copyfileobj(stream, out, length=8 * 1024 * 1024)
    size = partial.stat().st_size
    partial.rename(target)
    return {"storage_key": key, "mime": VIDEO_TYPES[ext], "size": size, "has_thumb": False}
