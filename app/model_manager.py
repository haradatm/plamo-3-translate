"""MLX model discovery, dynamic weight switching, and streaming translation engine."""

from __future__ import annotations

import gc
import json
import os
import threading
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Iterator

from huggingface_hub import constants as hf_constants
from huggingface_hub import scan_cache_dir

from app.languages import LANGUAGE_BY_CODE

DEFAULT_MODEL_ID = "pfnet/plamo-3-translate-0.8b-MLX-4bit"


def _format_size(num_bytes: int) -> str:
    if num_bytes <= 0:
        return "-"
    units = ["B", "KB", "MB", "GB", "TB"]
    size = float(num_bytes)
    for unit in units:
        if size < 1024.0 or unit == units[-1]:
            return f"{size:.1f} {unit}" if unit != "B" else f"{int(size)} B"
        size /= 1024.0
    return f"{num_bytes} B"


def _detect_template_capabilities(snapshot_path: Path, repo_id: str) -> tuple[bool, set[str]]:
    """Inspect chat_template.jinja / tokenizer_config.json for PLaMo 3 Translate kwargs."""
    template_text = ""
    jinja_path = snapshot_path / "chat_template.jinja"
    if jinja_path.is_file():
        try:
            template_text = jinja_path.read_text(encoding="utf-8")
        except OSError:
            pass

    if not template_text:
        tok_cfg = snapshot_path / "tokenizer_config.json"
        if tok_cfg.is_file():
            try:
                data = json.loads(tok_cfg.read_text(encoding="utf-8"))
                ct = data.get("chat_template")
                if isinstance(ct, str):
                    template_text = ct
            except (OSError, json.JSONDecodeError):
                pass

    supported_kwargs: set[str] = set()
    for key in ("target_lang", "source_lang", "form", "style", "context", "glossary"):
        if key in template_text:
            supported_kwargs.add(key)

    lower_id = repo_id.lower()
    is_plamo_translate = (
        "target_lang" in supported_kwargs
        or ("plamo" in lower_id and "translate" in lower_id)
    )
    return is_plamo_translate, supported_kwargs


def _inspect_snapshot(snapshot_path: Path, repo_id: str) -> tuple[bool, bool, bool]:
    """Return (has_weights, is_mlx, is_plamo_translate)."""
    if not snapshot_path.is_dir():
        return False, False, False

    has_config = (snapshot_path / "config.json").is_file()
    has_weights = any(snapshot_path.glob("*.safetensors")) or (snapshot_path / "weights.npz").is_file()

    is_mlx = "mlx" in repo_id.lower()
    if has_config and not is_mlx:
        try:
            cfg = json.loads((snapshot_path / "config.json").read_text(encoding="utf-8"))
            if "quantization" in cfg or "quantization_config" in cfg:
                is_mlx = True
        except (OSError, json.JSONDecodeError):
            pass

    is_plamo_translate, _ = _detect_template_capabilities(snapshot_path, repo_id)
    return (has_config and has_weights), is_mlx, is_plamo_translate


@dataclass
class CachedModelInfo:
    id: str
    local_path: str | None
    revision: str | None
    size_bytes: int
    size_human: str
    is_mlx: bool
    is_plamo_translate: bool
    is_downloaded: bool
    is_active: bool = False
    source: str = "hf_cache"


class ModelManager:
    """Manages cached Hugging Face weights and active mlx-lm model instance."""

    def __init__(self, default_model: str = DEFAULT_MODEL_ID) -> None:
        self._lock = threading.RLock()
        self._infer_lock = threading.Lock()
        self._default_model = default_model
        self._active_model_id: str | None = None
        self._active_local_path: Path | None = None
        self._model: Any = None
        self._tokenizer: Any = None
        self._is_plamo_translate: bool = False
        self._template_kwargs: set[str] = set()
        self._loading: bool = False
        self._loading_model_id: str | None = None
        self._last_error: str | None = None
        self._load_time_sec: float | None = None
        self._custom_paths: dict[str, Path] = {}

    @property
    def default_model(self) -> str:
        return self._default_model

    def _get_cache_dir(self) -> Path:
        env_cache = os.environ.get("HF_HUB_CACHE")
        if env_cache:
            return Path(env_cache).expanduser()
        env_home = os.environ.get("HF_HOME")
        if env_home:
            return Path(env_home).expanduser() / "hub"
        return Path(hf_constants.HF_HUB_CACHE).expanduser()

    def scan_models(self) -> list[CachedModelInfo]:
        """Discover models downloaded via `hf download` in the HF cache."""
        discovered: dict[str, CachedModelInfo] = {}
        cache_dir = self._get_cache_dir()

        # 1. Standard huggingface_hub cache scanner
        if cache_dir.is_dir():
            try:
                cache_info = scan_cache_dir(cache_dir)
                for repo in cache_info.repos:
                    if repo.repo_type != "model":
                        continue
                    revisions = sorted(
                        repo.revisions,
                        key=lambda r: r.last_modified,
                        reverse=True,
                    )
                    best_rev = None
                    for rev in revisions:
                        if "main" in rev.refs:
                            best_rev = rev
                            break
                    if best_rev is None and revisions:
                        best_rev = revisions[0]
                    if best_rev is None:
                        continue

                    snap = Path(best_rev.snapshot_path)
                    has_weights, is_mlx, is_plamo = _inspect_snapshot(snap, repo.repo_id)
                    if not has_weights:
                        continue

                    discovered[repo.repo_id] = CachedModelInfo(
                        id=repo.repo_id,
                        local_path=str(snap),
                        revision=best_rev.commit_hash[:8],
                        size_bytes=repo.size_on_disk,
                        size_human=_format_size(repo.size_on_disk),
                        is_mlx=is_mlx,
                        is_plamo_translate=is_plamo,
                        is_downloaded=True,
                        is_active=(repo.repo_id == self._active_model_id),
                        source="hf_cache",
                    )
            except Exception:
                pass

            # 2. Fallback directory scan for models--* directories
            for entry in sorted(cache_dir.glob("models--*")):
                if not entry.is_dir():
                    continue
                parts = entry.name.split("--")[1:]
                if not parts:
                    continue
                repo_id = "/".join(parts)
                if repo_id in discovered:
                    continue
                snapshots_dir = entry / "snapshots"
                if not snapshots_dir.is_dir():
                    continue
                rev_hash: str | None = None
                main_ref = entry / "refs" / "main"
                if main_ref.is_file():
                    rev_hash = main_ref.read_text(encoding="utf-8").strip()
                snap = snapshots_dir / rev_hash if rev_hash else None
                if snap is None or not snap.is_dir():
                    candidates = [p for p in snapshots_dir.iterdir() if p.is_dir()]
                    if not candidates:
                        continue
                    snap = max(candidates, key=lambda p: p.stat().st_mtime)
                    rev_hash = snap.name

                has_weights, is_mlx, is_plamo = _inspect_snapshot(snap, repo_id)
                if not has_weights:
                    continue

                size_bytes = sum(
                    f.stat().st_size for f in snap.rglob("*") if f.is_file()
                )
                discovered[repo_id] = CachedModelInfo(
                    id=repo_id,
                    local_path=str(snap),
                    revision=(rev_hash or "")[:8] or None,
                    size_bytes=size_bytes,
                    size_human=_format_size(size_bytes),
                    is_mlx=is_mlx,
                    is_plamo_translate=is_plamo,
                    is_downloaded=True,
                    is_active=(repo_id == self._active_model_id),
                    source="hf_cache",
                )

        # 3. Custom local paths added during runtime
        for model_id, path in self._custom_paths.items():
            if model_id in discovered or not path.is_dir():
                continue
            has_weights, is_mlx, is_plamo = _inspect_snapshot(path, model_id)
            size_bytes = sum(f.stat().st_size for f in path.rglob("*") if f.is_file())
            discovered[model_id] = CachedModelInfo(
                id=model_id,
                local_path=str(path),
                revision=None,
                size_bytes=size_bytes,
                size_human=_format_size(size_bytes),
                is_mlx=is_mlx,
                is_plamo_translate=is_plamo,
                is_downloaded=has_weights,
                is_active=(model_id == self._active_model_id),
                source="local_dir",
            )

        # Ensure default model appears in list even if cache scan didn't find snapshots
        if self._default_model not in discovered:
            discovered[self._default_model] = CachedModelInfo(
                id=self._default_model,
                local_path=None,
                revision=None,
                size_bytes=0,
                size_human="-",
                is_mlx="mlx" in self._default_model.lower(),
                is_plamo_translate="plamo" in self._default_model.lower(),
                is_downloaded=False,
                is_active=(self._default_model == self._active_model_id),
                source="default",
            )

        # Sort: default first, then PLaMo translate models, then MLX models, then others
        def sort_key(item: CachedModelInfo) -> tuple[int, int, int, int, str]:
            return (
                0 if item.id == self._default_model else 1,
                0 if item.is_plamo_translate else 1,
                0 if item.is_mlx else 1,
                0 if item.is_downloaded else 1,
                item.id.lower(),
            )

        return sorted(discovered.values(), key=sort_key)

    def _resolve_model_path(self, model_id: str) -> tuple[str, Path | None]:
        """Resolve a repo ID or local path to a concrete path if cached locally."""
        candidate_path = Path(model_id).expanduser()
        if candidate_path.is_dir():
            self._custom_paths[model_id] = candidate_path
            return str(candidate_path), candidate_path

        for item in self.scan_models():
            if item.id == model_id and item.local_path:
                p = Path(item.local_path)
                if p.is_dir():
                    return str(p), p

        return model_id, None

    def _unload_current(self) -> None:
        self._model = None
        self._tokenizer = None
        self._active_model_id = None
        self._active_local_path = None
        self._is_plamo_translate = False
        self._template_kwargs = set()
        gc.collect()
        try:
            import mlx.core as mx

            if hasattr(mx, "clear_cache"):
                mx.clear_cache()
            elif hasattr(mx, "metal") and hasattr(mx.metal, "clear_cache"):
                mx.metal.clear_cache()
        except Exception:
            pass

    def load_model(self, model_id: str, force_reload: bool = False) -> dict[str, Any]:
        """Load or switch to the specified MLX model."""
        model_id = model_id.strip()
        if not model_id:
            raise ValueError("Model ID must not be empty.")

        with self._lock:
            if (
                not force_reload
                and self._model is not None
                and self._active_model_id == model_id
            ):
                return self.get_status()

            self._loading = True
            self._loading_model_id = model_id
            self._last_error = None

        t0 = time.perf_counter()
        try:
            import inspect
            from mlx_lm import load as mlx_load

            load_target, resolved_path = self._resolve_model_path(model_id)
            load_kwargs: dict[str, Any] = {
                "tokenizer_config": {"trust_remote_code": True},
            }
            sig = inspect.signature(mlx_load)
            if "trust_remote_code" in sig.parameters:
                load_kwargs["trust_remote_code"] = True

            with self._infer_lock:
                with self._lock:
                    self._unload_current()

                model, tokenizer = mlx_load(load_target, **load_kwargs)

            if resolved_path is not None:
                is_plamo, tmpl_kwargs = _detect_template_capabilities(resolved_path, model_id)
            else:
                tmpl_str = getattr(tokenizer, "chat_template", "") or ""
                tmpl_kwargs = {
                    k
                    for k in ("target_lang", "source_lang", "form", "style", "context", "glossary")
                    if k in tmpl_str
                }
                is_plamo = "target_lang" in tmpl_kwargs or (
                    "plamo" in model_id.lower() and "translate" in model_id.lower()
                )

            elapsed = time.perf_counter() - t0
            with self._lock:
                self._model = model
                self._tokenizer = tokenizer
                self._active_model_id = model_id
                self._active_local_path = resolved_path
                self._is_plamo_translate = is_plamo
                self._template_kwargs = tmpl_kwargs
                self._load_time_sec = round(elapsed, 2)
                self._loading = False
                self._loading_model_id = None
                self._last_error = None

            return self.get_status()
        except Exception as exc:
            with self._lock:
                self._loading = False
                self._loading_model_id = None
                self._last_error = str(exc)
            raise

    def get_memory_info(self) -> dict[str, Any]:
        try:
            import mlx.core as mx

            if hasattr(mx, "get_active_memory"):
                active = int(mx.get_active_memory())
                peak = int(mx.get_peak_memory())
            else:
                active = int(mx.metal.get_active_memory())
                peak = int(mx.metal.get_peak_memory())
            return {
                "active_bytes": active,
                "active_human": _format_size(active),
                "peak_bytes": peak,
                "peak_human": _format_size(peak),
            }
        except Exception:
            return {
                "active_bytes": 0,
                "active_human": "-",
                "peak_bytes": 0,
                "peak_human": "-",
            }

    def get_status(self) -> dict[str, Any]:
        with self._lock:
            models = self.scan_models()
            return {
                "active_model": self._active_model_id,
                "default_model": self._default_model,
                "loaded": self._model is not None,
                "loading": self._loading,
                "loading_model": self._loading_model_id,
                "is_plamo_translate": self._is_plamo_translate,
                "supported_template_kwargs": sorted(self._template_kwargs),
                "load_time_sec": self._load_time_sec,
                "last_error": self._last_error,
                "cache_dir": str(self._get_cache_dir()),
                "memory": self.get_memory_info(),
                "models": [asdict(m) for m in models],
            }

    def _build_prompt(
        self,
        text: str,
        source_lang: str,
        target_lang: str,
        english_variant: str = "unspecified",
        japanese_form: str = "unspecified",
        context: str = "",
        glossary: list[dict[str, str]] | None = None,
    ) -> str:
        tokenizer = self._tokenizer
        if tokenizer is None:
            raise RuntimeError("No model is currently loaded.")

        effective_context_parts: list[str] = []
        if target_lang == "en" and english_variant == "us":
            effective_context_parts.append("Use American English spelling and expressions.")
        elif target_lang == "en" and english_variant == "uk":
            effective_context_parts.append("Use British English spelling and expressions.")
        if context.strip():
            effective_context_parts.append(context.strip())
        effective_context = "\n".join(effective_context_parts)

        clean_glossary = [
            {"source": item["source"].strip(), "target": item["target"].strip()}
            for item in (glossary or [])
            if item.get("source", "").strip() and item.get("target", "").strip()
        ]

        if self._is_plamo_translate and hasattr(tokenizer, "apply_chat_template"):
            messages = [{"role": "user", "content": text}]
            kwargs: dict[str, Any] = {
                "tokenize": False,
                "add_generation_prompt": True,
            }

            if target_lang and target_lang != "auto":
                kwargs["target_lang"] = target_lang
            elif "target_lang" in self._template_kwargs:
                # If target is auto, default to en if Japanese chars detected else ja
                has_jp = any(
                    "\u3040" <= ch <= "\u30ff" or "\u4e00" <= ch <= "\u9fff"
                    for ch in text
                )
                kwargs["target_lang"] = "en" if has_jp else "ja"

            if source_lang and source_lang != "auto":
                if not self._template_kwargs or "source_lang" in self._template_kwargs:
                    kwargs["source_lang"] = source_lang

            if target_lang == "ja" and japanese_form in ("plain", "polite"):
                if "form" in self._template_kwargs:
                    kwargs["form"] = japanese_form
                elif "style" in self._template_kwargs:
                    kwargs["style"] = japanese_form

            if effective_context and (
                not self._template_kwargs or "context" in self._template_kwargs
            ):
                kwargs["context"] = effective_context

            if clean_glossary and (
                not self._template_kwargs or "glossary" in self._template_kwargs
            ):
                kwargs["glossary"] = clean_glossary

            try:
                return tokenizer.apply_chat_template(messages, **kwargs)
            except TypeError:
                # Fallback with minimal kwargs if tokenizer template rejects extra args
                minimal_kwargs: dict[str, Any] = {
                    "tokenize": False,
                    "add_generation_prompt": True,
                }
                if "target_lang" in kwargs:
                    minimal_kwargs["target_lang"] = kwargs["target_lang"]
                try:
                    return tokenizer.apply_chat_template(messages, **minimal_kwargs)
                except Exception:
                    pass

        # Generic fallback for non-PLaMo-Translate MLX weights
        target_info = LANGUAGE_BY_CODE.get(target_lang)
        target_name = target_info.english_name if target_info else target_lang
        if target_lang == "auto":
            has_jp = any(
                "\u3040" <= ch <= "\u30ff" or "\u4e00" <= ch <= "\u9fff"
                for ch in text
            )
            target_name = "English" if has_jp else "Japanese"

        source_clause = ""
        if source_lang and source_lang != "auto":
            src_info = LANGUAGE_BY_CODE.get(source_lang)
            if src_info:
                source_clause = f" from {src_info.english_name}"

        instructions = [
            f"Translate the following text{source_clause} into {target_name}.",
            "Output only the translated text without explanations or quotes.",
        ]
        if target_lang == "ja" and japanese_form == "polite":
            instructions.append("Use polite Japanese (です・ます調).")
        elif target_lang == "ja" and japanese_form == "plain":
            instructions.append("Use plain Japanese (だ・である調).")
        if effective_context:
            instructions.append(f"Context: {effective_context}")
        if clean_glossary:
            pairs = ", ".join(f"{g['source']} -> {g['target']}" for g in clean_glossary)
            instructions.append(f"Glossary: {pairs}")

        system_prompt = " ".join(instructions)
        messages = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": text},
        ]
        if hasattr(tokenizer, "apply_chat_template") and getattr(tokenizer, "chat_template", None):
            try:
                return tokenizer.apply_chat_template(
                    messages, tokenize=False, add_generation_prompt=True
                )
            except Exception:
                pass
        return f"{system_prompt}\n\n{text}\n\nTranslation:\n"

    def stream_translate(
        self,
        text: str,
        source_lang: str = "ja",
        target_lang: str = "en",
        english_variant: str = "unspecified",
        japanese_form: str = "unspecified",
        context: str = "",
        glossary: list[dict[str, str]] | None = None,
        max_tokens: int | None = None,
        temperature: float = 0.0,
    ) -> Iterator[dict[str, Any]]:
        """Yield incremental translation tokens and final metrics."""
        if not text.strip():
            yield {"type": "done", "text": "", "tokens": 0, "tps": 0.0, "elapsed": 0.0}
            return

        if self._model is None or self._tokenizer is None:
            self.load_model(self._active_model_id or self._default_model)

        from mlx_lm import stream_generate
        from mlx_lm.sample_utils import make_sampler

        with self._infer_lock:
            prompt = self._build_prompt(
                text=text,
                source_lang=source_lang,
                target_lang=target_lang,
                english_variant=english_variant,
                japanese_form=japanese_form,
                context=context,
                glossary=glossary,
            )

            computed_max_tokens = max_tokens or max(512, min(4096, len(text) * 4))
            sampler = make_sampler(temp=temperature)
            t0 = time.perf_counter()
            accumulated: list[str] = []
            gen_tokens = 0
            gen_tps = 0.0
            prompt_tokens = 0

            for response in stream_generate(
                self._model,
                self._tokenizer,
                prompt=prompt,
                max_tokens=computed_max_tokens,
                sampler=sampler,
            ):
                piece = response.text or ""
                gen_tokens = getattr(response, "generation_tokens", gen_tokens + 1)
                gen_tps = float(getattr(response, "generation_tps", gen_tps) or 0.0)
                prompt_tokens = int(getattr(response, "prompt_tokens", prompt_tokens) or 0)

                if piece:
                    accumulated.append(piece)
                    yield {
                        "type": "delta",
                        "delta": piece,
                        "tokens": gen_tokens,
                        "tps": round(gen_tps, 1),
                    }

            elapsed = time.perf_counter() - t0
            full_text = "".join(accumulated).strip()
            yield {
                "type": "done",
                "text": full_text,
                "model": self._active_model_id,
                "tokens": gen_tokens,
                "prompt_tokens": prompt_tokens,
                "tps": round(gen_tps, 1),
                "elapsed": round(elapsed, 2),
            }
