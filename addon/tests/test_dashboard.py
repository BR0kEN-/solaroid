import json
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest

from solaroid.config import DtekConfig, NotificationsConfig, SolaroidConfig
from solaroid.dashboard import get_dashboard_port, start_dashboard_server, write_dashboard_runtime_config


def dashboard_config() -> SolaroidConfig:
    return SolaroidConfig(
        api="https://example.supabase.co/",
        token="secret-token",
        payload={},
        dtek=DtekConfig(
            department="dnem",
            accountId=0,
            phone="+380970000000",
            password="",
            intervalMinutes=60,
        ),
        notifications=NotificationsConfig(mobileServices=()),
    )


def test_get_dashboard_port_reads_runtime_config(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SOLAROID_DASHBOARD_PORT", "8123")

    assert get_dashboard_port() == 8123


@pytest.mark.parametrize("port", ("", "abc", "0", "65536"))
def test_get_dashboard_port_rejects_invalid_runtime_config(
    monkeypatch: pytest.MonkeyPatch,
    port: str,
) -> None:
    monkeypatch.setenv("SOLAROID_DASHBOARD_PORT", port)

    with pytest.raises(RuntimeError, match="SOLAROID_DASHBOARD_PORT"):
        get_dashboard_port()


def test_write_dashboard_runtime_config(tmp_path: Path) -> None:
    output = tmp_path / "runtime-config.js"
    write_dashboard_runtime_config(dashboard_config(), output)

    prefix = "window.__SOLAROID_RUNTIME_CONFIG__ = "
    content = output.read_text(encoding="utf-8")
    assert content.startswith(prefix)
    assert json.loads(content.removeprefix(prefix)) == {
        "apiUrl": "https://example.supabase.co/functions/v1/ingest",
        "token": "secret-token",
    }


def test_dashboard_server_serves_bundle_and_spa_fallback(tmp_path: Path) -> None:
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("dashboard", encoding="utf-8")
    (tmp_path / "assets" / "app.js").write_text("app", encoding="utf-8")
    server = start_dashboard_server(
        dashboard_config(),
        root=tmp_path,
        host="127.0.0.1",
        port=0,
        allowed_client_addresses=frozenset({"127.0.0.1"}),
    )
    base_url = f"http://127.0.0.1:{server.server_address[1]}"

    try:
        with urlopen(f"{base_url}/monthly") as response:
            assert response.read() == b"dashboard"
            assert response.headers["Cache-Control"] == "no-store"

        with urlopen(f"{base_url}/assets/app.js") as response:
            assert response.read() == b"app"
            assert response.headers["Cache-Control"] == "public, max-age=31536000, immutable"

        with urlopen(f"{base_url}/runtime-config.js") as response:
            content = response.read().decode()
            assert response.headers["Cache-Control"] == "no-store"
            assert '"token":"secret-token"' in content
    finally:
        server.shutdown()
        server.server_close()


@pytest.mark.parametrize("method", ("GET", "HEAD"))
def test_dashboard_server_rejects_non_ingress_client(tmp_path: Path, method: str) -> None:
    (tmp_path / "index.html").write_text("dashboard", encoding="utf-8")
    server = start_dashboard_server(
        dashboard_config(),
        root=tmp_path,
        host="127.0.0.1",
        port=0,
        allowed_client_addresses=frozenset({"172.30.32.2"}),
    )

    try:
        with pytest.raises(HTTPError) as error:
            urlopen(Request(f"http://127.0.0.1:{server.server_address[1]}/", method=method))
        assert error.value.code == 403
    finally:
        server.shutdown()
        server.server_close()
