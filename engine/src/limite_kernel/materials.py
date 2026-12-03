"""The table of materials, ``data/materials.json``, which limite's main reads too."""

import json
import re
from pathlib import Path
from typing import Any

TABLE = Path(__file__).parent / "data" / "materials.json"


def table() -> dict[str, Any]:
    return json.loads(TABLE.read_text(encoding="utf-8"))


def plain(name: str) -> str:
    """A name as it is matched: case, white space and hyphens aside."""
    return re.sub(r"[\s\-]", "", name).lower()


def find(name: str) -> dict[str, Any] | None:
    """The material of this name or alias. There is no nearest one: a name that is not known is none."""
    asked = plain(name)
    return next((one for one in table()["materials"] if asked in map(plain, [one["name"], *one["aliases"]])), None)
