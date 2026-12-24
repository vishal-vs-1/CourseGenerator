"""Built asset files are cached by the browser; the page itself is not."""

from __future__ import annotations

import asyncio
from pathlib import Path

from course_generator.web.app import _CachedStatic


def test_only_hashed_assets_are_cached_forever(tmp_path: Path) -> None:
    """A new build gets new asset names, so only those are safe to keep."""
    assets = tmp_path / "spa" / "assets"
    assets.mkdir(parents=True)
    (assets / "index-abc123.js").write_text("export {};", encoding="utf-8")
    (tmp_path / "spa" / "index.html").write_text("<html></html>", encoding="utf-8")
    static = _CachedStatic(directory=str(tmp_path))
    scope = {"type": "http", "method": "GET", "headers": []}

    asset = asyncio.run(static.get_response("spa/assets/index-abc123.js", scope))
    page = asyncio.run(static.get_response("spa/index.html", scope))

    assert "immutable" in asset.headers["cache-control"]
    assert "cache-control" not in page.headers
