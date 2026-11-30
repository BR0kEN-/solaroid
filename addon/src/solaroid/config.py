from base64 import b64encode
from dataclasses import dataclass
from functools import cached_property
from json import load as json_load
from pathlib import Path
from typing import Any, Literal


CONFIG_PATH = Path("/data/options.json")


@dataclass(frozen=True)
class DtekConfig:
    department: Literal["dnem", "krem", "kem", "oem"]
    accountId: int
    phone: str
    password: str
    intervalMinutes: int

    def __post_init__(self) -> None:
        if isinstance(self.accountId, bool) or not isinstance(self.accountId, int) or self.accountId < 0:
            raise ValueError("dtek.accountId must be a non-negative integer")

    @cached_property
    def enabled(self) -> bool:
        return (
            self.accountId > 0
            and self.phone != "+380970000000"
            and self.password != ""
        )

    @cached_property
    def auth(self) -> str:
        return b64encode(f"{self.phone}:{self.password}".encode("utf-8")).decode("ascii")


@dataclass(frozen=True)
class NotificationsConfig:
    mobileServices: tuple[str, ...]


@dataclass(frozen=True)
class SolaroidConfig:
    api: str
    token: str
    payload: dict[str, Any]
    dtek: DtekConfig
    notifications: NotificationsConfig

    @cached_property
    def url(self) -> str:
        return f"{self.api.rstrip('/')}/functions/v1/ingest"


def load_config(path: Path = CONFIG_PATH) -> SolaroidConfig:
    with path.open(encoding="utf-8") as file:
        data = json_load(file)

    currency = data.setdefault("payload", {}).setdefault("today", {}).setdefault("currency", {})
    currency.setdefault("uahUsd", 0)
    currency.setdefault("uahEur", 0)

    monetary = data["payload"].setdefault("thisMonth", {}).setdefault("monetary", {})
    monetary_export = monetary.get("export")
    if isinstance(monetary_export, dict) and not any(
        monetary_export.get(key) for key in ("value", "day", "night")
    ):
        monetary.pop("export")

    data["dtek"].pop("cookies", None)
    data["dtek"].pop("endpoint", None)
    data["dtek"].pop("cf_access_client_id", None)
    data["dtek"].pop("cf_access_client_secret", None)
    data["dtek"].pop("cloudflare", None)
    data["dtek"].setdefault("department", "dnem")
    if isinstance(data["dtek"].get("accountId"), str):
        data["dtek"]["accountId"] = 0
    data["dtek"].setdefault("accountId", 0)
    data["dtek"] = DtekConfig(**data["dtek"])

    data.setdefault("notifications", {"mobileServices": ("notify.notify_admins",)})
    data["notifications"] = NotificationsConfig(**data["notifications"])

    return SolaroidConfig(**data)
