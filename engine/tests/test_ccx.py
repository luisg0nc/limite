import os
import stat
import sys

import pytest

from limite_kernel import ccx
from limite_kernel.events import EngineError


def a_program(folder, name: str, body: str):
    folder.mkdir(exist_ok=True)
    path = folder / name
    path.write_text(f"#!{sys.executable}\n{body}")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    return path


def says(version: str) -> str:
    # As the real one does: `ccx -v` says its version and exits 201.
    return f"print()\nprint('This is Version {version}')\nraise SystemExit(201)\n"


def test_ccx_is_found_before_a_versioned_one(tmp_path):
    a_program(tmp_path / "bin", "ccx_2.23", says("2.23"))
    a_program(tmp_path / "bin", "ccx", says("2.21"))
    assert ccx.find_ccx(str(tmp_path / "bin")).endswith("/ccx")
    assert ccx.ccx_version(str(tmp_path / "bin")) == ("2.21", None)


def test_the_newest_versioned_ccx(tmp_path):
    for name in ("ccx_2.9", "ccx_2.22", "ccx_2.20", "ccx_2.23_MT", "ccx_2.cfg"):
        a_program(tmp_path / "a", name, says("x"))
    a_program(tmp_path / "b", "ccx_2.21", says("x"))
    found = ccx.find_ccx(os.pathsep.join([str(tmp_path / "a"), str(tmp_path / "b"), str(tmp_path / "gone")]))
    assert found.endswith("/ccx_2.23_MT")


def test_no_ccx(tmp_path):
    assert ccx.find_ccx(str(tmp_path)) is None
    version, problem = ccx.ccx_version(str(tmp_path))
    assert version is None and "was not found" in problem


def test_an_old_ccx_is_not_taken(tmp_path):
    a_program(tmp_path / "bin", "ccx", says("2.17"))
    version, problem = ccx.ccx_version(str(tmp_path / "bin"))
    assert version is None
    assert problem == "CalculiX 2.17 was found; limite needs 2.20 or later"


def test_a_ccx_that_does_not_start(tmp_path):
    a_program(tmp_path / "bin", "ccx", "import sys\nprint('ccx: error while loading shared libraries: libgfortran.so.5', file=sys.stderr)\nraise SystemExit(127)\n")
    assert ccx.ccx_version(str(tmp_path / "bin")) == (None, "ccx: error while loading shared libraries: libgfortran.so.5")


def test_ccx_s_error_line():
    output = (
        " *ERROR reading *ELEMENT: node           99\n        does not exist\n"
        " *ERROR reading *ELEMENT. Card image:\n        1,1,2\n"
    )
    assert ccx.error_line(output) == "*ERROR reading *ELEMENT: node 99 does not exist"
    assert ccx.error_line("all is well\n") is None


def solve(tmp_path, body: str, run_s: float = 540, limit_s: float = 30, threads: int = 3):
    program = a_program(tmp_path / "bin", "ccx", body)
    ccx.run_ccx(str(program), tmp_path, "study", threads, limit_s, run_s, tmp_path / "run.log")


def test_ccx_runs_with_its_threads(tmp_path):
    solve(tmp_path, "import os, sys\nopen('told', 'w').write(os.environ['OMP_NUM_THREADS'] + ' ' + ' '.join(sys.argv[1:]))\nopen('study.frd', 'w').write('x')\n")
    assert (tmp_path / "told").read_text() == "3 -i study"


@pytest.mark.parametrize(
    ("body", "words"),
    [
        # The real one has exited 0 after an error, and 201 after one.
        ("print(' *ERROR in e_c3d: nonpositive jacobian')\n", "*ERROR in e_c3d: nonpositive jacobian"),
        ("print('Segmentation fault')\nraise SystemExit(139)\n", "Segmentation fault"),
        ("print('done')\n", "CalculiX wrote no results"),
    ],
)
def test_a_ccx_that_fails(tmp_path, body, words):
    with pytest.raises(EngineError) as error:
        solve(tmp_path, body)
    assert (error.value.code, error.value.stage) == ("solve", "solve")
    assert words in error.value.message


def test_a_ccx_past_its_time(tmp_path):
    with pytest.raises(EngineError) as error:
        solve(tmp_path, "import time\ntime.sleep(60)\n", run_s=540, limit_s=0.5)
    assert (error.value.code, error.value.stage) == ("timeout", "solve")
    assert error.value.message == "CalculiX did not finish in 9 minutes: set mesh_mm coarser"


def test_no_time_left_starts_no_ccx(tmp_path):
    with pytest.raises(EngineError) as error:
        solve(tmp_path, "open('ran', 'w')\n", limit_s=-1)
    assert error.value.code == "timeout"
    assert not (tmp_path / "ran").exists()
