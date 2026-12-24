"""Reports which optional tools are installed and how to install the others.

Boundaries:
- Only looks tools up; never runs, installs, or downloads anything.
- Returns plain data; the settings route serves it and the SPA shows it.
"""

from __future__ import annotations

import importlib.util
import shutil
import sys
from dataclasses import dataclass

from .pipeline.visual import tesseract_path


@dataclass(frozen=True)
class SetupItem:
    """One optional tool."""

    key: str
    label: str
    needed_for: str
    installed: bool
    fix: str


def _has_module(name: str) -> bool:
    """True when a Python package can be imported."""
    return importlib.util.find_spec(name) is not None


def _system_command(windows: str, macos: str, linux: str, platform: str) -> str:
    """Pick the install command for the given ``sys.platform`` value."""
    if platform == "win32":
        return windows
    return macos if platform == "darwin" else linux


def check_setup(speech_model_installed: bool, platform: str = sys.platform) -> list[SetupItem]:
    """List every optional tool with its state and install command.

    Args:
        speech_model_installed: Whether the local speech model is downloaded.
        platform: ``sys.platform`` value; tests pass other systems.

    Returns:
        Items in the order a new user needs them.
    """
    return [
        SetupItem(
            key="youtube",
            label="yt-dlp",
            needed_for="YouTube videos and playlists",
            installed=_has_module("yt_dlp") or shutil.which("yt-dlp") is not None,
            fix='pip install -e ".[media]"',
        ),
        SetupItem(
            key="pdf",
            label="PyMuPDF",
            needed_for="PDF books",
            installed=_has_module("fitz"),
            fix='pip install -e ".[pdf]"',
        ),
        SetupItem(
            key="ffmpeg",
            label="FFmpeg",
            needed_for="Audio files, videos without captions, and on-screen text",
            installed=all(shutil.which(name) for name in ("ffmpeg", "ffprobe")),
            fix=_system_command(
                "winget install Gyan.FFmpeg",
                "brew install ffmpeg",
                "sudo apt install ffmpeg",
                platform,
            ),
        ),
        SetupItem(
            key="speech_engine",
            label="Speech engine",
            needed_for="Audio files and videos without captions",
            installed=_has_module("sherpa_onnx"),
            fix='pip install -e ".[ml]"',
        ),
        SetupItem(
            key="speech_model",
            label="Speech model",
            needed_for="Audio files and videos without captions",
            installed=speech_model_installed,
            fix="Download it in the Speech-to-Text tab",
        ),
        SetupItem(
            key="ocr",
            label="Tesseract",
            needed_for="On-screen text in videos and scanned PDF pages",
            installed=tesseract_path(platform) is not None,
            fix=_system_command(
                "winget install UB-Mannheim.TesseractOCR",
                "brew install tesseract",
                "sudo apt install tesseract-ocr",
                platform,
            ),
        ),
    ]
