"""CLI entrypoint to launch the local PLaMo 3 Translate MLX web app."""

from __future__ import annotations

import argparse
import os

import uvicorn

from app.model_manager import DEFAULT_MODEL_ID


def cli() -> None:
    parser = argparse.ArgumentParser(
        description="Run local PLaMo 3 Translate Web UI with mlx-lm"
    )
    parser.add_argument(
        "--host",
        default=os.environ.get("PLAMO_HOST", "127.0.0.1"),
        help="Host address to bind (default: 127.0.0.1)",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=int(os.environ.get("PLAMO_PORT", "8000")),
        help="Port number to listen on (default: 8000)",
    )
    parser.add_argument(
        "--model",
        default=os.environ.get("PLAMO_MODEL", DEFAULT_MODEL_ID),
        help=f"Initial Hugging Face model ID or local path (default: {DEFAULT_MODEL_ID})",
    )
    parser.add_argument(
        "--no-preload",
        action="store_true",
        help="Do not preload the default model at startup (load on first request or selection)",
    )
    args = parser.parse_args()

    os.environ["PLAMO_MODEL"] = args.model
    if args.no_preload:
        os.environ["PLAMO_NO_PRELOAD"] = "1"

    print(f"Starting PLaMo 3 Translate Local Web UI on http://{args.host}:{args.port}")
    print(f"Default model: {args.model}")
    uvicorn.run(
        "app.server:app",
        host=args.host,
        port=args.port,
        reload=False,
    )


if __name__ == "__main__":
    cli()
