"""What a run says: one JSON object to a line of stdout, and the failure that ends a solve."""

import json
import sys
from typing import Any


class EngineError(Exception):
    """Why a solve ends without a result: a code, words a person reads, and the stage it was at."""

    def __init__(self, code: str, message: str, stage: str):
        super().__init__(message)
        self.code, self.message, self.stage = code, message, stage


def emit(line: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(line, separators=(",", ":"), allow_nan=False) + "\n")
    sys.stdout.flush()


#: The stage the run is at: the one a fault of the engine's own is said to be of.
current = "mesh"


def stage(name: str, line: str, fraction: float | None = None) -> None:
    global current
    current = name
    emit({"event": "stage", "stage": name, "line": line, **({} if fraction is None else {"fraction": fraction})})


def failed(code: str, message: str, at: str) -> None:
    emit({"ok": False, "error": {"code": code, "message": message, "stage": at}})
