"""Health probes, favicon, legacy redirects, and SPA shell serving routes.

Serves the built React shell for ``/app`` and unknown non-API pages (with a
true 404 status), redirects legacy ``/settings``/``/courses``/``/sessions``
bookmarks into the SPA preserving query strings, and keeps liveness endpoints.

Boundaries:
- No JSON API business routes; API routers live in sibling modules.
- ``spa_index_response`` and ``is_api_request`` are shared with app-level
  exception handlers.
"""

from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response

_WEB_DIR = Path(__file__).parent.parent
_INDEX_FILE = _WEB_DIR / "static" / "spa" / "index.html"


def is_api_request(request: Request) -> bool:
    """True for JSON API requests, which get JSON errors instead of pages."""
    return request.url.path.startswith("/api/")


def spa_index_response(status_code: int = 200) -> Response:
    """Serve the built SPA shell; non-API 404s keep their 404 status."""
    if not _INDEX_FILE.exists():
        return JSONResponse(
            {
                "detail": (
                    "Frontend not built yet. Run `npm install && npm run build` "
                    "in the webui/ directory."
                )
            },
            status_code=503,
        )
    return FileResponse(_INDEX_FILE, status_code=status_code)


def _legacy_redirect(request: Request, target: str) -> Response:
    """Redirect a legacy URL into the SPA while preserving its query string."""
    query = request.url.query
    location = f"{target}?{query}" if query else target
    return RedirectResponse(location, status_code=302)


def build_spa_router() -> APIRouter:
    """Create the static/SPA/redirect/health route group.

    Returns:
        APIRouter with favicon, health probes, legacy redirects, and SPA shell
        routes registered.
    """
    router = APIRouter()

    @router.get("/favicon.ico")
    def favicon() -> Response:
        """Inline SVG favicon so older bookmarks never 404."""
        svg = (
            "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'>"
            "<rect width='100' height='100' rx='22' fill='#2b5cff'/>"
            "<text x='50' y='68' font-size='52' font-family='sans-serif' "
            "font-weight='bold' fill='white' text-anchor='middle'>C</text></svg>"
        )
        return Response(content=svg, media_type="image/svg+xml")

    @router.get("/healthz")
    @router.get("/health")
    def healthz() -> dict[str, str]:
        """Liveness probe used by tests and local checks."""
        return {"status": "ok"}

    @router.get("/")
    def index() -> Response:
        """Root always lands in the SPA."""
        return RedirectResponse("/app", status_code=302)

    @router.get("/settings", include_in_schema=False)
    def legacy_settings(request: Request) -> Response:
        """Send the old /settings bookmark to the SPA settings route."""
        return _legacy_redirect(request, "/app/settings")

    @router.get("/courses", include_in_schema=False)
    @router.get("/sessions", include_in_schema=False)
    def legacy_roots(request: Request) -> Response:
        """Send legacy bare list URLs into the SPA."""
        return _legacy_redirect(request, "/app")

    @router.get("/courses/{rest:path}", include_in_schema=False)
    def legacy_course(rest: str, request: Request) -> Response:
        """Preserve deep links to old /courses/... URLs inside the SPA."""
        return _legacy_redirect(request, f"/app/courses/{rest}")

    @router.get("/sessions/{rest:path}", include_in_schema=False)
    def legacy_session(rest: str, request: Request) -> Response:
        """Preserve deep links to old /sessions/... URLs inside the SPA."""
        return _legacy_redirect(request, f"/app/sessions/{rest}")

    @router.get("/app", include_in_schema=False)
    @router.get("/app/{path:path}", include_in_schema=False)
    def spa(path: str = "") -> Response:
        """Serve the built SPA shell for client-side routing under /app."""
        return spa_index_response()

    return router
