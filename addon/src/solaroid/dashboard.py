import json
import logging
from collections.abc import Callable
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from os import environ
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from .config import SolaroidConfig


DASHBOARD_ROOT = Path("/opt/solaroid-dashboard")
DASHBOARD_HOST = "0.0.0.0"
DASHBOARD_PORT_ENV = "SOLAROID_DASHBOARD_PORT"
SUPERVISOR_INGRESS_ADDRESS = "172.30.32.2"
INDEX_FILENAME = "index.html"
RUNTIME_CONFIG_FILENAME = "runtime-config.js"
INDEX_PATH = f"/{INDEX_FILENAME}"
RUNTIME_CONFIG_PATH = f"/{RUNTIME_CONFIG_FILENAME}"
ASSETS_PATH_PREFIX = "/assets/"
NO_STORE_PATHS = frozenset({"/", INDEX_PATH, RUNTIME_CONFIG_PATH})
NO_STORE_CACHE_CONTROL = "no-store"
IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable"


def get_dashboard_port() -> int:
    try:
        port = int(environ[DASHBOARD_PORT_ENV])
    except (KeyError, ValueError) as error:
        raise RuntimeError(f"{DASHBOARD_PORT_ENV} must be a valid port") from error

    if not 1 <= port <= 65535:
        raise RuntimeError(f"{DASHBOARD_PORT_ENV} must be between 1 and 65535")

    return port


def write_dashboard_runtime_config(
    config: SolaroidConfig,
    path: Path = DASHBOARD_ROOT / RUNTIME_CONFIG_FILENAME,
) -> None:
    runtime_config = {
        "apiUrl": config.url,
        "token": config.token,
    }
    serialized_config = json.dumps(runtime_config, separators=(",", ":"))
    content = f"window.__SOLAROID_RUNTIME_CONFIG__ = {serialized_config}\n"
    path.write_text(content, encoding="utf-8")


class DashboardRequestHandler(SimpleHTTPRequestHandler):
    def __init__(
        self,
        *args: object,
        directory: str,
        allowed_client_addresses: frozenset[str],
        **kwargs: object,
    ) -> None:
        self.allowed_client_addresses = allowed_client_addresses
        super().__init__(*args, directory=directory, **kwargs)

    def _client_is_allowed(self) -> bool:
        return self.client_address[0] in self.allowed_client_addresses

    def _serve_authorized(self, serve: Callable[[], None]) -> None:
        if not self._client_is_allowed():
            self.send_error(403)
            return
        serve()

    def _request_path(self) -> str:
        return urlsplit(self.path).path

    def do_GET(self) -> None:
        self._serve_authorized(super().do_GET)

    def do_HEAD(self) -> None:
        self._serve_authorized(super().do_HEAD)

    def send_head(self):
        request_path = self._request_path()
        target = Path(self.translate_path(request_path))
        if not target.exists() and not request_path.startswith(ASSETS_PATH_PREFIX):
            original_path = self.path
            self.path = INDEX_PATH
            try:
                return super().send_head()
            finally:
                self.path = original_path
        return super().send_head()

    def end_headers(self) -> None:
        request_path = self._request_path()
        served_path = Path(self.translate_path(request_path))
        if request_path in NO_STORE_PATHS or served_path.name in {INDEX_FILENAME, RUNTIME_CONFIG_FILENAME}:
            self.send_header("Cache-Control", NO_STORE_CACHE_CONTROL)
        elif request_path.startswith(ASSETS_PATH_PREFIX):
            self.send_header("Cache-Control", IMMUTABLE_CACHE_CONTROL)
        super().end_headers()

    def log_message(self, format: str, *args: object) -> None:
        logging.debug("Dashboard: " + format, *args)


class DashboardServer(ThreadingHTTPServer):
    daemon_threads = True


def start_dashboard_server(
    config: SolaroidConfig,
    *,
    root: Path = DASHBOARD_ROOT,
    host: str = DASHBOARD_HOST,
    port: int,
    allowed_client_addresses: frozenset[str] = frozenset({SUPERVISOR_INGRESS_ADDRESS}),
) -> DashboardServer:
    if not (root / INDEX_FILENAME).is_file():
        raise FileNotFoundError(f"Dashboard bundle is missing from {root}")

    write_dashboard_runtime_config(config, root / RUNTIME_CONFIG_FILENAME)
    handler = partial(
        DashboardRequestHandler,
        directory=str(root),
        allowed_client_addresses=allowed_client_addresses,
    )
    server = DashboardServer((host, port), handler)
    Thread(target=server.serve_forever, name="solaroid-dashboard", daemon=True).start()
    logging.info("Dashboard ingress listening on %s:%s", host, server.server_address[1])
    return server
