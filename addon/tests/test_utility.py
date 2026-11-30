import json
import base64
import time
from datetime import date
from pathlib import Path

import pytest

from solaroid.config import DtekConfig
from solaroid.utility import (
    DTEK_REQUEST_TIMEOUT,
    Dtek,
    UtilityMeterFetchError,
    UtilityMeterStaleError,
    dtek_auth_url,
    dtek_history_url,
    expected_utility_month,
    fetch_history,
    utility_payload,
)


FIXTURES = Path(__file__).parent / "__fixtures__"


def response_payload() -> dict[str, object]:
    return load_fixture("two-zone-export-meter.json")


def total_export_payload() -> dict[str, object]:
    return load_fixture("total-export-meter.json")


def stale_payload() -> dict[str, object]:
    payload = response_payload()
    data = payload["data"]
    if not isinstance(data, dict):
        raise AssertionError("fixture data must be an object")
    items = data["items"]
    if not isinstance(items, list):
        raise AssertionError("fixture items must be a list")

    data["items"] = [
        item
        for item in items
        if isinstance(item, dict) and item.get("date") in {"31.05.2026", "30.04.2026"}
    ]

    return payload


def automated_month_readings(read_at: str, values: tuple[int, int, int, int]) -> list[dict[str, object]]:
    return [
        {
            "date": read_at,
            "value": value,
            "type": "А",
            "scale": scale,
            "blocked": "",
            "inactive": "",
            "energyCode": energy_code,
            "time": "23:57",
        }
        for energy_code, scale, value in (
            ("01", "04", values[0]),
            ("01", "05", values[1]),
            ("03", "04", values[2]),
            ("03", "05", values[3]),
        )
    ]


def load_fixture(name: str) -> dict[str, object]:
    with (FIXTURES / name).open(encoding="utf-8") as file:
        payload = json.load(file)

    if not isinstance(payload, dict):
        raise AssertionError(f"{name} must contain a JSON object")

    return payload


def config(department: str = "dnem") -> DtekConfig:
    return DtekConfig(
        department=department,
        accountId=120002030125,
        phone="+380971234567",
        password="secret",
        intervalMinutes=0,
    )


def slow_config() -> DtekConfig:
    return DtekConfig(
        department="dnem",
        accountId=120002030125,
        phone="+380971234567",
        password="secret",
        intervalMinutes=60,
    )


@pytest.mark.parametrize(
    "account_id",
    [-1, "120002030125", True],
)
def test_account_id_must_be_a_non_negative_integer(account_id: object) -> None:
    with pytest.raises(ValueError, match="accountId must be a non-negative integer"):
        DtekConfig(
            department="dnem",
            accountId=account_id,  # type: ignore[arg-type]
            phone="+380971234567",
            password="secret",
            intervalMinutes=60,
        )


def test_zero_account_id_disables_dtek() -> None:
    assert DtekConfig(
        department="dnem",
        accountId=0,
        phone="+380971234567",
        password="secret",
        intervalMinutes=60,
    ).enabled is False


def expected_two_zone_payload() -> dict[str, object]:
    return {
        "month": "2026-06",
        "import": {"day": 58, "night": 108},
        "export": {"day": 2432, "night": 22},
        "records": {
            "current": "2026-06-30 23:59",
            "previous": "2026-05-31 23:59",
        },
    }


def test_uses_previous_reading_month_for_delta() -> None:
    payload = utility_payload(response_payload())

    assert payload == expected_two_zone_payload()


def test_accepts_complete_reading_three_days_before_month_end() -> None:
    payload = {
        "data": {
            "items": [
                *automated_month_readings("29.10.2026", (120, 250, 500, 5)),
                *automated_month_readings("30.09.2026", (100, 200, 300, 5)),
            ],
        },
    }

    assert utility_payload(payload, "2026-10") == {
        "month": "2026-10",
        "import": {"day": 20, "night": 50},
        "export": {"day": 200, "night": 0},
        "records": {
            "current": "2026-10-29 23:57",
            "previous": "2026-09-30 23:57",
        },
    }


def test_record_dates_keep_minute_precision() -> None:
    payload = response_payload()
    data = payload["data"]
    if not isinstance(data, dict):
        raise AssertionError("fixture data must be an object")
    items = data["items"]
    if not isinstance(items, list):
        raise AssertionError("fixture items must be a list")
    for item in items:
        if isinstance(item, dict) and item.get("time") == "23:59":
            item["time"] = "23:59:50"

    assert utility_payload(payload) == expected_two_zone_payload()


def test_supports_total_export_meter_as_day_with_zero_night() -> None:
    payload = utility_payload(total_export_payload())

    assert payload["month"] == "2026-06"
    assert payload["import"] == {"day": 40, "night": 392}
    assert payload["export"] == {"day": 1701, "night": 0}
    assert payload["records"] == {
        "current": "2026-06-29 23:57",
        "previous": "2026-05-31 23:59",
    }


def test_rejects_stale_payload_when_expected_month_missing() -> None:
    with pytest.raises(ValueError, match="latest 2026-05, expected 2026-06"):
        utility_payload(stale_payload(), "2026-06")


def test_expected_utility_month_covers_start_grace_only() -> None:
    assert expected_utility_month(date(2026, 6, 30)) is None
    assert expected_utility_month(date(2026, 7, 1)) == "2026-06"
    assert expected_utility_month(date(2026, 7, 3)) == "2026-06"
    assert expected_utility_month(date(2026, 7, 4)) is None


def test_fetch_history_authenticates_then_requests_account_history(monkeypatch) -> None:
    calls: list[dict[str, object]] = []

    class Response:
        def __init__(self, payload: dict[str, object]) -> None:
            self.payload = payload

        def raise_for_status(self) -> None:
            pass

        def json(self) -> dict[str, object]:
            return self.payload

    responses = [Response({"user": {"token": "dtek-token"}}), Response(response_payload())]

    def post(
        url: str,
        headers: dict[str, str],
        json: dict[str, object],
        timeout: int,
    ) -> Response:
        calls.append({"url": url, "headers": headers, "json": json, "timeout": timeout})
        return responses[len(calls) - 1]

    monkeypatch.setattr("solaroid.utility.requests.post", post)

    payload = fetch_history(config("krem"))

    token = base64.b64encode(b"+380971234567:secret").decode("ascii")
    assert calls == [
        {
            "url": dtek_auth_url("krem"),
            "headers": {
                "Authorization": f"Basic {token}",
                "Accept": "application/json",
            },
            "json": {
                "site": "krem",
                "phone": "+380971234567",
                "language": "en-US",
                "platform": "MacIntel",
                "userType": "person",
            },
            "timeout": DTEK_REQUEST_TIMEOUT,
        },
        {
            "url": dtek_history_url("krem"),
            "headers": {
                "Authorization": "Bearer dtek-token",
                "Accept": "application/json",
            },
            "json": {
                "url": "/person/cust_data_history",
                "token": "dtek-token",
                "account": "120002030125",
                "userType": "person",
            },
            "timeout": DTEK_REQUEST_TIMEOUT,
        },
    ]
    assert payload == response_payload()


def test_fetch_history_rejects_auth_response_without_token(monkeypatch) -> None:
    class Response:
        def raise_for_status(self) -> None:
            pass

        def json(self) -> dict[str, object]:
            return {"status": "fail"}

    monkeypatch.setattr("solaroid.utility.requests.post", lambda *_args, **_kwargs: Response())

    with pytest.raises(ValueError, match="missing user.token"):
        fetch_history(config())


def test_failed_fetch_updates_failure_state_without_clearing_cached_payload(tmp_path, monkeypatch) -> None:
    cached_payload = {"month": "2026-07", "import": {"day": 1, "night": 2}, "export": {"day": 3, "night": 4}}
    path = tmp_path / "state.json"
    path.write_text(json.dumps({"checkedAt": 0, "payload": cached_payload}), encoding="utf-8")

    def fetch() -> None:
        raise RuntimeError("blocked secret")

    monkeypatch.setattr("solaroid.utility.expected_utility_month", lambda: None)
    monkeypatch.setattr("solaroid.utility.fetch_history", lambda _config: fetch())

    with pytest.raises(UtilityMeterFetchError) as first:
        Dtek(config(), path).get_values()
    with pytest.raises(UtilityMeterFetchError) as second:
        Dtek(config(), path).get_values()

    state = json.loads(path.read_text(encoding="utf-8"))

    assert first.value.failure_count == 1
    assert second.value.failure_count == 2
    assert state["failureCount"] == 2
    assert state["payload"] == cached_payload
    assert "secret" not in state["lastError"]


def test_recent_failure_retries_without_waiting_for_interval(tmp_path, monkeypatch) -> None:
    path = tmp_path / "state.json"
    path.write_text(
        json.dumps(
            {
                "checkedAt": time.time(),
                "payload": None,
                "failureCount": 1,
                "lastFailureAt": time.time(),
                "lastSuccessAt": None,
                "lastError": "JSONDecodeError",
            }
        ),
        encoding="utf-8",
    )
    fetch_calls = 0

    def fetch(_config: DtekConfig) -> dict[str, object]:
        nonlocal fetch_calls
        fetch_calls += 1
        return response_payload()

    monkeypatch.setattr("solaroid.utility.expected_utility_month", lambda: "2026-06")
    monkeypatch.setattr("solaroid.utility.fetch_history", fetch)

    payload = Dtek(slow_config(), path).get_values()
    state = json.loads(path.read_text(encoding="utf-8"))

    assert fetch_calls == 1
    assert payload == expected_two_zone_payload()
    assert state["failureCount"] == 0
    assert state["lastError"] is None


def test_success_resets_failure_state(tmp_path, monkeypatch) -> None:
    path = tmp_path / "state.json"
    path.write_text(
        json.dumps(
            {
                "checkedAt": 0,
                "payload": None,
                "failureCount": 2,
                "lastFailureAt": 1,
                "lastSuccessAt": None,
                "lastError": "blocked",
            }
        ),
        encoding="utf-8",
    )

    monkeypatch.setattr("solaroid.utility.expected_utility_month", lambda: "2026-06")
    monkeypatch.setattr("solaroid.utility.fetch_history", lambda _config: response_payload())

    dtek = Dtek(config(), path)
    payload = dtek.get_values()
    state = json.loads(path.read_text(encoding="utf-8"))

    assert payload == expected_two_zone_payload()
    assert dtek.recovered_from_failure is True
    assert state["failureCount"] == 0
    assert state["lastFailureAt"] is None
    assert state["lastError"] is None
    assert isinstance(state["lastSuccessAt"], float)


def test_stale_success_keeps_cached_payload_without_failure_state(tmp_path, monkeypatch) -> None:
    cached_payload = {"month": "2026-05", "import": {"day": 1, "night": 2}, "export": {"day": 3, "night": 4}}
    path = tmp_path / "state.json"
    path.write_text(
        json.dumps(
            {
                "checkedAt": 0,
                "payload": cached_payload,
                "failureCount": 2,
                "lastFailureAt": 1,
                "lastSuccessAt": None,
                "lastError": "blocked",
            }
        ),
        encoding="utf-8",
    )

    monkeypatch.setattr("solaroid.utility.expected_utility_month", lambda: "2026-06")
    monkeypatch.setattr("solaroid.utility.fetch_history", lambda _config: stale_payload())
    dtek = Dtek(config(), path)

    with pytest.raises(UtilityMeterStaleError) as error:
        dtek.get_values()

    state = json.loads(path.read_text(encoding="utf-8"))

    assert "Utility response stale" in error.value.message
    assert dtek.recovered_from_failure is True
    assert state["failureCount"] == 0
    assert state["payload"] == cached_payload
    assert state["lastFailureAt"] is None
    assert state["lastError"] is None
    assert isinstance(state["lastSuccessAt"], float)
