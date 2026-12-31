"""macOS Vision Framework OCR bridge for extracting text from cropped PDF regions."""

from __future__ import annotations

import base64
import json
import re
import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Any

APP_DIR = Path(__file__).parent
SWIFT_SRC = APP_DIR / "vision_ocr.swift"
BIN_DIR = APP_DIR / "bin"
OCR_BIN = BIN_DIR / "vision_ocr"

_BUILD_LOCK = threading.Lock()


def ensure_ocr_binary() -> Path:
    """Compile vision_ocr.swift into app/bin/vision_ocr if missing or outdated."""
    with _BUILD_LOCK:
        BIN_DIR.mkdir(parents=True, exist_ok=True)
        needs_build = (
            not OCR_BIN.is_file()
            or OCR_BIN.stat().st_mtime < SWIFT_SRC.stat().st_mtime
        )
        if needs_build:
            cache_dir = Path(tempfile.gettempdir()) / "plamo-swift-module-cache"
            cache_dir.mkdir(parents=True, exist_ok=True)
            proc = subprocess.run(
                [
                    "swiftc",
                    "-O",
                    "-module-cache-path",
                    str(cache_dir),
                    str(SWIFT_SRC),
                    "-o",
                    str(OCR_BIN),
                ],
                capture_output=True,
                text=True,
                timeout=60,
            )
            if proc.returncode != 0:
                raise RuntimeError(
                    f"Failed to compile Vision OCR helper: {proc.stderr.strip() or proc.stdout.strip()}"
                )
        return OCR_BIN


def clean_academic_linebreaks(text: str) -> str:
    """Join hard line-wraps typical of two-column PDFs while preserving paragraphs."""
    if not text:
        return ""
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    # Remove hyphenation across line breaks (e.g., "trans-\nlation" -> "translation")
    text = re.sub(r"([A-Za-z])-\n([A-Za-z])", r"\1\2", text)
    # Preserve blank lines as paragraph breaks, join single newlines cleanly
    paragraphs = re.split(r"\n{2,}", text)
    cleaned: list[str] = []
    for para in paragraphs:
        lines = [line.strip() for line in para.split("\n") if line.strip()]
        if not lines:
            continue
        joined = lines[0]
        for nxt in lines[1:]:
            # Avoid inserting space between CJK characters
            if re.search(r"[\u3000-\u9fff\uff00-\uffef]$", joined) and re.match(
                r"^[\u3000-\u9fff\uff00-\uffef]", nxt
            ):
                joined += nxt
            else:
                joined += " " + nxt
        cleaned.append(joined)
    return "\n\n".join(cleaned)


def recognize_image_base64(
    image_data_url: str,
    languages: list[str] | None = None,
    join_lines: bool = True,
) -> dict[str, Any]:
    """Run macOS Vision OCR on a base64 PNG/JPEG data URL or raw base64 string."""
    raw_b64 = image_data_url.strip()
    if "," in raw_b64 and raw_b64.startswith("data:"):
        raw_b64 = raw_b64.split(",", 1)[1]

    try:
        image_bytes = base64.b64decode(raw_b64)
    except Exception as exc:
        raise ValueError(f"Invalid base64 image data: {exc}") from exc

    if not image_bytes:
        raise ValueError("Empty image payload.")

    binary = ensure_ocr_binary()
    lang_arg = ",".join(languages or ["en-US", "ja-JP"])

    with tempfile.NamedTemporaryFile(suffix=".png", delete=True) as tmp:
        tmp.write(image_bytes)
        tmp.flush()

        proc = subprocess.run(
            [str(binary), tmp.name, lang_arg],
            capture_output=True,
            text=True,
            timeout=30,
        )

    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.strip() or "Vision OCR execution failed.")

    parsed = json.loads(proc.stdout)
    raw_text = parsed.get("text", "")
    final_text = clean_academic_linebreaks(raw_text) if join_lines else raw_text
    return {
        "text": final_text,
        "raw_text": raw_text,
        "lines": parsed.get("lines", []),
    }
