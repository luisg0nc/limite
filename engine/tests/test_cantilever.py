"""A steel beam 100 x 10 x 10 mm, held at x = 0 and pushed down with 100 N on its end, against beam theory."""

import json
import subprocess
import sys

import numpy as np
import pytest

from conftest import a_job
from limite_kernel import mesh
from limite_kernel.materials import find

pytestmark = [pytest.mark.gmsh, pytest.mark.ccx]


def beam_step(tmp_path):
    (tmp_path / "beam.geo").write_text('SetFactory("OpenCASCADE");\nBox(1) = {0, 0, 0, 100, 10, 10};\n')
    subprocess.run([sys.executable, mesh.gmsh_program(), "beam.geo", "-0", "-o", "beam.step", "-format", "step"], cwd=tmp_path, check=True, capture_output=True)
    return tmp_path / "beam.step"


def solve_beam(tmp_path, write_job, *, material, force=None, name="out", **changes):
    """The beam held at x = 0 with `force` on its end: the folder it was solved into and the lines it said. `changes`
    are keys of the job that take the place of these, such as other loads."""
    end = lambda x, towards: {"type": "plane", "area": 100.0, "centre": [x, 5, 5], "normal": [towards, 0, 0]}
    job = a_job(
        **{
            "step": str(beam_step(tmp_path)),
            "faces": {"beam/body/F1": end(0, -1), "beam/body/F2": end(100, 1)},
            "fixed": [{"name": "wall", "faces": ["beam/body/F1"]}],
            "loads": [{"name": "tip", "force_n": force, "faces": ["beam/body/F2"]}],
            "material": material,
            **changes,
        }
    )
    out = tmp_path / name
    done = subprocess.run([sys.executable, "-m", "limite_kernel", "solve", "--job", str(write_job(job)), "--out", str(out)], capture_output=True, text=True)
    lines = [json.loads(line) for line in done.stdout.splitlines()]
    assert done.returncode == 0 and lines[-1]["ok"], lines[-1]
    return out, lines


def printed_petg(down):
    petg = find("PETG")
    told = {key: petg[key] for key in ("name", "e_mpa", "poisson", "density", "limit_mpa", "limit_is", "layers")}
    return {**told, "kind": "layered", "down": down}


def at_mid_span(out) -> float:
    """Von Mises at the top surface's node nearest mid-span."""
    rows = np.fromfile(out / "probe.bin", "<f4").reshape(-1, 5)
    top = rows[np.abs(rows[:, 2] - 10) < 1e-4]
    return float(top[np.argmin(np.hypot(top[:, 0] - 50, top[:, 1] - 5))][3])


def test_a_beam_printed_standing_is_weakest_between_its_layers(tmp_path, write_job):
    """Printed flat (-z on the bed) the layers lie along the beam, and its bending pulls along them. Printed standing on
    an end (+x on the bed) the layers cross it, and its bending pulls them apart."""
    results = {}
    for name, down in (("flat", [0, 0, -1]), ("standing", [1, 0, 0])):
        out, lines = solve_beam(tmp_path, write_job, force=[0, 0, -100], material=printed_petg(down), name=name)
        results[name] = lines[-1]["result"]
        # Statics: the stress at mid-span is the same whatever the layers do.
        assert at_mid_span(out) == pytest.approx(30, rel=0.10)
    standing, flat = results["standing"], results["flat"]
    # The drawing is of von Mises and its colours end at the largest, which is said whatever governs.
    for name, result in results.items():
        surface = np.fromfile(tmp_path / name / "probe.bin", "<f4").reshape(-1, 5)[:, 3]
        assert result["mises_max_mpa"] == pytest.approx(float(surface.max()), rel=1e-6)
    assert flat["mises_max_mpa"] == flat["stress"]["max_mpa"]
    # Standing, the pull governs and is another number. Here it is the larger: at the held edge the part is pulled every
    # way at once, which von Mises does not count.
    assert standing["mises_max_mpa"] != pytest.approx(standing["stress"]["max_mpa"], rel=0.01)
    assert standing["governs"] == "pull between layers"
    assert standing["limit"] == {"mpa": find("PETG")["layers"]["pull_z_mpa"], "is": "tensile"}
    assert standing["factor"] == pytest.approx(standing["limit"]["mpa"] / standing["stress"]["max_mpa"])
    # It is the top, which the load stretches, at the held end.
    assert standing["stress"]["at"][0] == pytest.approx(0, abs=2.5) and standing["stress"]["at"][2] == pytest.approx(10, abs=0.5)
    assert flat["governs"] == "von Mises"
    assert standing["factor"] < flat["factor"]
    assert standing["estimate"] == "printed in layers, +x on the bed; layer strengths are typical values for PETG, not of this printer"
    assert flat["estimate"].startswith("printed in layers, -z on the bed;")
    # Bending is along the beam: standing, its stiffness is the one across the layers.
    assert standing["deflection"]["max_mm"] / flat["deflection"]["max_mm"] == pytest.approx(2100 / 1087, rel=0.05)


@pytest.mark.parametrize(("down", "stiffness"), [([1, 0, 0], 1087), ([-1, 0, 0], 1087), ([0, 1, 0], 2100), ([0, 0, -1], 2100)])
def test_calculix_takes_the_stiffness_across_the_layers_along_the_way_the_print_grew(tmp_path, write_job, down, stiffness):
    """A 1000 N pull along the beam stretches it by P L / (A E), with E the one along x in this print. It also holds
    the stresses CalculiX writes to the part's frame: turned to the layers' own, the pull would not be read as one."""
    out, lines = solve_beam(tmp_path, write_job, force=[1000, 0, 0], material=printed_petg(down))
    result = lines[-1]["result"]
    assert result["deflection"]["max_mm"] == pytest.approx(1000 * 100 / (100 * stiffness), rel=0.03)
    rows = np.fromfile(out / "probe.bin", "<f4").reshape(-1, 5)
    middle = rows[np.abs(rows[:, 0] - 50) < 2]
    assert middle[:, 3] == pytest.approx(10, rel=0.02)


def test_the_cantilever(tmp_path, write_job):
    out, lines = solve_beam(
        tmp_path,
        write_job,
        force=[0, 0, -100],
        material={"name": "steel", "kind": "even", "e_mpa": 210000, "poisson": 0.3, "density": 7.85e-9, "limit_mpa": 235, "limit_is": "yield"},
    )
    stages = [line["stage"] for line in lines[:-1]]
    assert list(dict.fromkeys(stages)) == ["mesh", "deck", "solve", "read", "draw"]
    result = lines[-1]["result"]
    assert result == json.loads((out / "result.json").read_text())
    assert sorted(path.name for path in out.iterdir()) == ["probe.bin", "result.json", "run.log", "study.glb", "study.refs.json"]

    # P L³ / (3 E I) = 100 x 100³ / (3 x 210000 x 10⁴ / 12).
    assert result["deflection"]["max_mm"] == pytest.approx(0.1905, rel=0.05)
    assert result["deflection"]["at"][0] == pytest.approx(100, abs=0.5)
    assert result["stress"]["at"][0] == pytest.approx(0, abs=2.5)  # the largest is at the held end
    assert result["limit"] == {"mpa": 235, "is": "yield"}
    assert result["factor"] == pytest.approx(235 / result["stress"]["max_mpa"])
    assert result["mises_max_mpa"] == result["stress"]["max_mpa"]
    assert result["governs"] == "von Mises" and result["estimate"] is None
    assert result["faces"] == {"beam/body/F1": {"surface": 1}, "beam/body/F2": {"surface": 2}}
    assert result["mesh"]["size_mm"] == 2.0 and result["mesh"]["elements"] > 1000
    assert result["solve"]["threads"] == 2

    # At mid-span the bending moment is 100 N x 50 mm, so M c / I = 30 MPa along the top.
    rows = np.fromfile(out / "probe.bin", "<f4").reshape(-1, 5)
    top = rows[np.abs(rows[:, 2] - 10) < 1e-4]
    nearest = top[np.argmin(np.hypot(top[:, 0] - 50, top[:, 1] - 5))]
    assert nearest[3] == pytest.approx(30, rel=0.10)

    log = (out / "run.log").read_text().splitlines()
    assert 0 < len(log) <= 200
    assert any("gmsh" in line.lower() for line in log) and any("CalculiX" in line for line in log)
