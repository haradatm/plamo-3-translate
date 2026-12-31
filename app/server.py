"""FastAPI server for local PLaMo 3 Translate Web UI."""

from __future__ import annotations

import asyncio
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from app.languages import get_languages_payload
from app.model_manager import DEFAULT_MODEL_ID, ModelManager
from app.ocr import recognize_image_base64

STATIC_DIR = Path(__file__).parent / "static"


class GlossaryItem(BaseModel):
    source: str = ""
    target: str = ""


class TranslateRequest(BaseModel):
    text: str = Field(..., max_length=50000)
    source_lang: str = "ja"
    target_lang: str = "en"
    english_variant: str = "unspecified"  # unspecified | us | uk
    japanese_form: str = "unspecified"  # unspecified | polite | plain
    context: str = ""
    glossary: list[GlossaryItem] = Field(default_factory=list)
    max_tokens: int | None = Field(default=None, ge=16, le=8192)
    temperature: float = Field(default=0.0, ge=0.0, le=1.5)


class SelectModelRequest(BaseModel):
    model_id: str
    force_reload: bool = False


class OCRRequest(BaseModel):
    image: str
    languages: list[str] = Field(default_factory=lambda: ["en-US", "ja-JP"])
    join_lines: bool = True


def _normalize_pdf_url(raw_url: str) -> str:
    url = raw_url.strip()
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise ValueError("URL must start with http:// or https://")

    # Helpful shortcuts for common academic paper links
    if parsed.netloc in ("arxiv.org", "www.arxiv.org") and parsed.path.startswith("/abs/"):
        paper_id = parsed.path[len("/abs/"):].strip("/")
        return f"https://arxiv.org/pdf/{paper_id}.pdf"
    if parsed.netloc in ("openreview.net", "www.openreview.net") and parsed.path == "/forum":
        return urllib.parse.urlunparse(parsed._replace(path="/pdf"))
    return url


def _fetch_pdf_bytes(raw_url: str, max_bytes: int = 80 * 1024 * 1024) -> tuple[bytes, str]:
    url = _normalize_pdf_url(raw_url)
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            "Accept": "application/pdf,application/octet-stream;q=0.9,*/*;q=0.8",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        content_type = resp.headers.get("Content-Type", "")
        chunks: list[bytes] = []
        total = 0
        while True:
            chunk = resp.read(65536)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                raise ValueError("PDF file exceeds the 80 MB limit.")
            chunks.append(chunk)
        data = b"".join(chunks)

    if not data.startswith(b"%PDF") and "pdf" not in content_type.lower():
        raise ValueError(
            f"指定された URL は PDF ではありませんでした (Content-Type: {content_type or 'unknown'})。"
        )
    return data, url


def _search_arxiv(query: str, max_results: int = 8) -> list[dict[str, Any]]:
    """Search arXiv Atom API and return paper metadata with direct PDF links."""
    q = query.strip()
    if q:
        search_query = f"all:{q}"
        sort_by = "relevance"
    else:
        # Default recent AI/ML/NLP papers when submitted with an empty query
        search_query = "cat:cs.AI OR cat:cs.CL OR cat:cs.LG"
        sort_by = "submittedDate"

    params = urllib.parse.urlencode(
        {
            "search_query": search_query,
            "start": 0,
            "max_results": max_results,
            "sortBy": sort_by,
            "sortOrder": "descending",
        }
    )
    api_url = f"https://export.arxiv.org/api/query?{params}"
    req = urllib.request.Request(
        api_url,
        headers={"User-Agent": "PDF-Translator-Local-MLX/1.0"},
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        xml_bytes = resp.read()

    ns = {"atom": "http://www.w3.org/2005/Atom"}
    root = ET.fromstring(xml_bytes)
    results: list[dict[str, Any]] = []

    for entry in root.findall("atom:entry", ns):
        raw_id = (entry.findtext("atom:id", default="", namespaces=ns) or "").strip()
        title = re.sub(r"\s+", " ", (entry.findtext("atom:title", default="", namespaces=ns) or "")).strip()
        summary = re.sub(r"\s+", " ", (entry.findtext("atom:summary", default="", namespaces=ns) or "")).strip()
        published = (entry.findtext("atom:published", default="", namespaces=ns) or "")[:10]

        authors = [
            (a.findtext("atom:name", default="", namespaces=ns) or "").strip()
            for a in entry.findall("atom:author", ns)
        ]
        authors = [a for a in authors if a]

        pdf_url = ""
        for link in entry.findall("atom:link", ns):
            if link.attrib.get("title") == "pdf" or link.attrib.get("type") == "application/pdf":
                pdf_url = link.attrib.get("href", "")
                break
        if not pdf_url and "/abs/" in raw_id:
            pdf_url = raw_id.replace("/abs/", "/pdf/") + ".pdf"
        if pdf_url.startswith("http://arxiv.org/"):
            pdf_url = pdf_url.replace("http://arxiv.org/", "https://arxiv.org/", 1)

        arxiv_id = raw_id.rsplit("/", 1)[-1] if raw_id else ""
        if title and pdf_url:
            results.append(
                {
                    "id": arxiv_id,
                    "title": title,
                    "authors": authors[:4],
                    "author_count": len(authors),
                    "published": published,
                    "summary": summary[:220] + ("..." if len(summary) > 220 else ""),
                    "pdf_url": pdf_url,
                }
            )
    return results


def create_app(
    default_model: str | None = None,
    preload: bool = True,
) -> FastAPI:
    selected_default = (
        default_model
        or os.environ.get("PLAMO_MODEL")
        or DEFAULT_MODEL_ID
    )
    manager = ModelManager(default_model=selected_default)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        if preload and os.environ.get("PLAMO_NO_PRELOAD", "").lower() not in ("1", "true", "yes"):
            # Preload default model in background so the UI opens immediately
            async def _bg_preload() -> None:
                try:
                    await asyncio.to_thread(manager.load_model, selected_default)
                except Exception as exc:
                    print(f"[PLaMo Translate] Startup preload skipped/failed: {exc}")

            asyncio.create_task(_bg_preload())
        yield

    app = FastAPI(title="PLaMo 3 Translate (Local MLX)", lifespan=lifespan)
    app.state.manager = manager

    if STATIC_DIR.is_dir():
        app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

    @app.get("/")
    async def index() -> FileResponse:
        return FileResponse(STATIC_DIR / "index.html")

    @app.get("/api/health")
    async def health() -> dict[str, Any]:
        status = manager.get_status()
        return {
            "ok": True,
            "loaded": status["loaded"],
            "loading": status["loading"],
            "active_model": status["active_model"],
        }

    @app.get("/api/languages")
    async def languages() -> dict[str, Any]:
        return {"languages": get_languages_payload()}

    @app.get("/api/models")
    async def list_models() -> dict[str, Any]:
        return await asyncio.to_thread(manager.get_status)

    @app.post("/api/models/refresh")
    async def refresh_models() -> dict[str, Any]:
        return await asyncio.to_thread(manager.get_status)

    @app.post("/api/models/select")
    async def select_model(req: SelectModelRequest) -> dict[str, Any]:
        try:
            return await asyncio.to_thread(
                manager.load_model,
                req.model_id,
                req.force_reload,
            )
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/api/pdf/search")
    async def search_pdf(
        q: str = Query(default="", max_length=300),
        max_results: int = Query(default=8, ge=1, le=20),
    ) -> dict[str, Any]:
        try:
            items = await asyncio.to_thread(_search_arxiv, q, max_results)
            return {"query": q, "results": items}
        except Exception as exc:
            raise HTTPException(
                status_code=502,
                detail=f"arXiv 検索に失敗しました: {exc}",
            ) from exc

    @app.get("/api/pdf/fetch")
    async def fetch_pdf(url: str = Query(..., min_length=8)) -> Response:
        try:
            data, resolved_url = await asyncio.to_thread(_fetch_pdf_bytes, url)
            return Response(
                content=data,
                media_type="application/pdf",
                headers={
                    "X-Resolved-PDF-URL": resolved_url,
                    "Cache-Control": "no-store",
                },
            )
        except urllib.error.HTTPError as exc:
            raise HTTPException(
                status_code=exc.code if 400 <= exc.code < 600 else 502,
                detail=f"PDF の取得に失敗しました (HTTP {exc.code}): {exc.reason}",
            ) from exc
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/ocr")
    async def ocr_region(req: OCRRequest) -> dict[str, Any]:
        try:
            return await asyncio.to_thread(
                recognize_image_base64,
                req.image,
                req.languages,
                req.join_lines,
            )
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"OCR エラー: {exc}") from exc

    @app.post("/api/translate")
    async def translate(req: TranslateRequest) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            result: dict[str, Any] = {"text": ""}
            for event in manager.stream_translate(
                text=req.text,
                source_lang=req.source_lang,
                target_lang=req.target_lang,
                english_variant=req.english_variant,
                japanese_form=req.japanese_form,
                context=req.context,
                glossary=[g.model_dump() for g in req.glossary],
                max_tokens=req.max_tokens,
                temperature=req.temperature,
            ):
                if event["type"] == "done":
                    result = event
            return result

        try:
            return await asyncio.to_thread(_run)
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    @app.post("/api/translate-stream")
    async def translate_stream(req: TranslateRequest) -> StreamingResponse:
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()

        def _producer() -> None:
            try:
                for event in manager.stream_translate(
                    text=req.text,
                    source_lang=req.source_lang,
                    target_lang=req.target_lang,
                    english_variant=req.english_variant,
                    japanese_form=req.japanese_form,
                    context=req.context,
                    glossary=[g.model_dump() for g in req.glossary],
                    max_tokens=req.max_tokens,
                    temperature=req.temperature,
                ):
                    loop.call_soon_threadsafe(queue.put_nowait, event)
            except Exception as exc:
                loop.call_soon_threadsafe(
                    queue.put_nowait,
                    {"type": "error", "message": str(exc)},
                )
            finally:
                loop.call_soon_threadsafe(queue.put_nowait, None)

        loop.run_in_executor(None, _producer)

        async def _event_generator():
            while True:
                item = await queue.get()
                if item is None:
                    break
                yield f"data: {json.dumps(item, ensure_ascii=False)}\n\n"

        return StreamingResponse(
            _event_generator(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    return app


app = create_app()
