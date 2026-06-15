"""Image processing utilities."""

from io import BytesIO
from pathlib import Path  # noqa: TC003
from typing import NamedTuple

import httpx
from PIL import Image


class ImageProcessingError(Exception):
    """Base exception for image processing errors."""


class InvalidImageError(ImageProcessingError):
    """Raised when image format is invalid or unsupported."""


class ImageDownloadError(ImageProcessingError):
    """Raised when image download fails."""


class InsufficientStorageError(ImageProcessingError):
    """Raised when disk space is insufficient."""


class ProcessedImage(NamedTuple):
    """A single processed image variant."""

    data: bytes
    width: int
    height: int


def _resize_image(image: Image.Image, max_dimension: int) -> Image.Image:
    """Resize image maintaining aspect ratio if either dimension exceeds max."""
    width, height = image.size

    if width <= max_dimension and height <= max_dimension:
        return image

    if width > height:
        new_width = max_dimension
        new_height = int(height * (max_dimension / width))
    else:
        new_height = max_dimension
        new_width = int(width * (max_dimension / height))

    return image.resize((new_width, new_height), Image.Resampling.LANCZOS)


def _normalize_mode(image: Image.Image) -> tuple[Image.Image, bool]:
    """Normalise to a WebP-compatible mode, returning (image, palette_transparency).

    WebP doesn't support all modes. Convert to RGBA when the source has transparency
    and to RGB otherwise. Transparency covers alpha-channel modes (RGBA, LA, PA) and
    images whose transparency lives in a `transparency` chunk rather than an alpha
    channel (palette PNGs, or RGB PNGs with a colour-key tRNS) — a plain RGB conversion
    of the latter would flatten it onto the palette's background colour.

    This must run before any resize: the transparent pixels of a colour-keyed image
    still carry the key colour (e.g. green), and resizing in RGBA weights them by their
    zero alpha so the colour is dropped. Resizing first, while still colour-keyed,
    bleeds that colour into the anti-aliased edge and produces a halo.
    """
    if image.mode in ("RGBA", "LA", "PA"):
        return (image if image.mode == "RGBA" else image.convert("RGBA"), False)
    if "transparency" in image.info:
        return image.convert("RGBA"), True
    return (image if image.mode == "RGB" else image.convert("RGB")), False


def _convert_to_webp(
    image: Image.Image, quality: int, *, palette_transparency: bool
) -> bytes:
    """Convert an already mode-normalised image to WebP.

    Colour-keyed/palette transparency leaves a stale colour in the now-transparent
    pixels (e.g. a green background). Lossy WebP keeps that hidden colour, which
    browsers bleed into the visible edge as a halo when scaling. Encode just these
    losslessly; genuine alpha images never had this colour and stay lossy to avoid the
    ~5x size cost.
    """
    output = BytesIO()
    if palette_transparency:
        image.save(output, format="WEBP", lossless=True)
    else:
        image.save(output, format="WEBP", quality=quality)
    return output.getvalue()


def save_image_file(path: Path, data: bytes) -> None:
    """Save image bytes to path, creating parent directories if needed."""
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    except OSError as e:
        if e.errno == 28:  # ENOSPC: No space left on device  # noqa: PLR2004
            msg = "Not enough disk space"
            raise InsufficientStorageError(msg) from e
        raise


async def fetch_image_from_url(url: str) -> bytes:
    """Fetch image data from URL. Caller should wrap with asyncio.timeout()."""
    try:
        async with httpx.AsyncClient() as client:
            response = await client.get(url, follow_redirects=True)
            response.raise_for_status()
            return response.content
    except httpx.HTTPError as e:
        msg = f"Could not fetch image from URL: {e}"
        raise ImageDownloadError(msg) from e


def process_image(
    image_data: bytes, max_dimension: int, quality: int
) -> ProcessedImage:
    """Process image: resize to max dimension and convert to WebP.

    Parameters
    ----------
    image_data : bytes
        Raw image bytes in any supported format (JPEG, PNG, WebP, etc.)
    max_dimension : int
        Maximum width or height. Image is resized to fit within this dimension
        while maintaining aspect ratio. Images smaller than this are not upscaled.
    quality : int
        WebP quality level (0-100)

    Returns
    -------
    ProcessedImage
        Processed image with WebP data, width, and height.

    Raises
    ------
    InvalidImageError
        If image format is invalid, unsupported, or file is too large to process.
    """
    try:
        image = Image.open(BytesIO(image_data))
    except Exception as e:
        msg = "Invalid or unsupported image format"
        raise InvalidImageError(msg) from e

    # Verify it's a valid image by trying to load it
    try:
        image.load()
    except Exception as e:
        msg = "Image file too large to process"
        raise InvalidImageError(msg) from e

    # Normalise mode before resizing: colour-keyed transparency must be moved into a
    # real alpha channel first, otherwise the resampler bleeds the key colour into the
    # edge (a halo). Then resize and encode.
    normalized, palette_transparency = _normalize_mode(image)
    resized = _resize_image(normalized, max_dimension)
    width, height = resized.size
    webp_data = _convert_to_webp(
        resized, quality, palette_transparency=palette_transparency
    )

    return ProcessedImage(data=webp_data, width=width, height=height)
