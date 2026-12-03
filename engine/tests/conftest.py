import json
from pathlib import Path

import pytest

from limite_kernel import ccx, mesh

FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture
def fixtures() -> Path:
    return FIXTURES


@pytest.fixture
def cube():
    """A 10 mm cube from the origin, as gmsh wrote it: surfaces 1 and 2 are x = 0 and 10, 3 and 4 y, 5 and 6 z."""
    return mesh.read_msh(FIXTURES / "cube.msh")


def a_job(**changes):
    """A job that reads: the cube held at its bottom, pushed on its top."""
    job = {
        "protocol": 1,
        "step": str(FIXTURES / "cube.step"),
        "faces": {
            "cube/body/F5": {"type": "plane", "area": 100.0, "centre": [5, 5, 0], "normal": [0, 0, -1]},
            "cube/body/F6": {"type": "plane", "area": 100.0, "centre": [5, 5, 10], "normal": [0, 0, 1]},
        },
        "fixed": [{"name": "wall", "faces": ["cube/body/F5"]}],
        "loads": [{"name": "hook", "force_n": [0, 0, -200], "faces": ["cube/body/F6"]}],
        "material": {"name": "PETG", "kind": "even", "e_mpa": 2100, "poisson": 0.38, "density": 1.27e-9, "limit_mpa": 50, "limit_is": "yield"},
        "mesh": {"size_mm": 2.0, "most_elements": 200000},
        "threads": 2,
        "run_s": 540,
    }
    job.update(changes)
    return job


@pytest.fixture
def write_job(tmp_path):
    def write(job) -> Path:
        path = tmp_path / "job.json"
        # `json.dumps` writes NaN as `NaN`, which the engine's reader takes and has to refuse.
        path.write_text(json.dumps(job))
        return path

    return write


def pytest_collection_modifyitems(items):
    """A marked test skips itself where its program is missing, or does not start."""
    asked: dict[str, str | None] = {}

    def why_not(program: str) -> str | None:
        if program not in asked:
            version, problem = (mesh.gmsh_version if program == "gmsh" else ccx.ccx_version)()
            asked[program] = None if version else problem
        return asked[program]

    for item in items:
        for program in ("gmsh", "ccx"):
            if item.get_closest_marker(program) and (reason := why_not(program)):
                item.add_marker(pytest.mark.skip(reason=reason))
