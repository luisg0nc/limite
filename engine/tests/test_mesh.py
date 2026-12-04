import os
import stat
import subprocess
import sys
import time

import numpy as np
import pytest

from limite_kernel import mesh, programs
from limite_kernel.events import EngineError


def test_the_geo_script():
    assert mesh.geo_text("part.step", 2.0) == (
        'Geometry.OCCTargetUnit = "MM";\n'
        'Merge "part.step";\n'
        "surfaces() = Surface{:};\n"
        "For i In {0:#surfaces()-1}\n"
        "  Physical Surface(surfaces(i)) = {surfaces(i)};\n"
        "EndFor\n"
        "volumes() = Volume{:};\n"
        "Physical Volume(1) = {volumes()};\n"
        "Mesh.ElementOrder = 2;\n"
        "Mesh.MeshSizeMax = 2;\n"
        "Mesh.Binary = 0;\n"
    )


def test_a_msh_gives_nodes_tetrahedra_and_surfaces(cube):
    assert cube.nodes.shape[1] == 3
    assert cube.tets.shape[1] == 10
    assert sorted(cube.surfaces) == [1, 2, 3, 4, 5, 6]
    assert all(triangles.shape[1] == 6 for triangles in cube.surfaces.values())
    # Every node is one of a tetrahedron, and each index is of a node.
    assert sorted(np.unique(cube.tets)) == list(range(len(cube.nodes)))
    np.testing.assert_allclose(cube.nodes.min(axis=0), [0, 0, 0], atol=1e-9)
    np.testing.assert_allclose(cube.nodes.max(axis=0), [10, 10, 10], atol=1e-9)
    # The mid-side nodes of a straight edge are half way along it.
    corners = cube.nodes[cube.tets[0]]
    for mid, (a, b) in enumerate([(0, 1), (1, 2), (2, 0), (3, 0), (2, 3), (1, 3)], start=4):
        np.testing.assert_allclose(corners[mid], (corners[a] + corners[b]) / 2, atol=1e-9)


def test_surface_triangles_are_turned_outward(cube):
    middle = cube.nodes.mean(axis=0)
    for triangles in cube.surfaces.values():
        a, b, c, ab, bc, ca = np.moveaxis(cube.nodes[triangles], 1, 0)
        out = np.einsum("ij,ij->i", np.cross(b - a, c - a), (a + b + c) / 3 - middle)
        assert (out > 0).all()
        # Turned or not, each mid-side node stays on its side.
        np.testing.assert_allclose(ab, (a + b) / 2, atol=1e-9)
        np.testing.assert_allclose(bc, (b + c) / 2, atol=1e-9)
        np.testing.assert_allclose(ca, (c + a) / 2, atol=1e-9)


def test_too_big_says_the_size_that_would_fit():
    with pytest.raises(EngineError) as error:
        mesh.hold_to(312_000, 200_000, 2.0)
    # 2 mm by the square root of 312/200, rounded up to 0.1 mm: as the elements of a thin wall go.
    assert error.value.code == "too_big"
    assert error.value.message == "The mesh has 312 000 elements, past the 200 000 a study may solve: set mesh_mm to 2.5 or more"
    mesh.hold_to(200_000, 200_000, 2.0)


def test_a_size_that_comes_out_whole_is_not_rounded_past():
    # 1.1 mm by the square root of 4 is 2.2 mm, though a float makes it a hair more: not 2.3.
    with pytest.raises(EngineError) as error:
        mesh.hold_to(800, 200, 1.1)
    assert error.value.message.endswith("set mesh_mm to 2.2 or more")


def test_the_pieces_of_a_mesh(cube):
    assert mesh.pieces(cube.tets, len(cube.nodes)) == 1
    twice = np.vstack([cube.tets, cube.tets + len(cube.nodes)])
    assert mesh.pieces(twice, 2 * len(cube.nodes)) == 2


def script(path, body: str):
    path.write_text(f"#!{sys.executable}\n{body}")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    return path


#: A Mac's own, by its path.
PS = "/bin/ps"


def alive(pid: int) -> bool:
    if sys.platform == "darwin":  # No /proc there.
        said = subprocess.run([PS, "-o", "state=", "-p", str(pid)], capture_output=True, text=True, errors="replace")
        # A pid that is not there is a quiet exit 1. Anything else `ps` fails at must not read as "gone".
        if said.returncode != 0 and (said.returncode != 1 or said.stderr.strip()):
            raise RuntimeError(f"ps failed for {pid} with {said.returncode}: {said.stderr.strip()}")
        state = said.stdout.strip()
        return bool(state) and not state.startswith("Z")
    try:
        with open(f"/proc/{pid}/stat") as told:
            # `Z` has ended and waits to be reaped; `X` is being reaped.
            return told.read().rsplit(")", 1)[1].split()[0] not in ("Z", "X")
    except (FileNotFoundError, ProcessLookupError):
        return False


@pytest.mark.parametrize("handed", [False, True])
def test_a_program_the_engine_starts_gets_no_pythonpath(tmp_path, monkeypatch, handed):
    """The host runs the engine from its source through PYTHONPATH, which is the engine's alone: neither gmsh nor
    CalculiX sees it."""
    from limite_kernel.programs import run

    monkeypatch.setenv("PYTHONPATH", str(tmp_path / "engine-src"))
    told = script(tmp_path / "told", "import os\nprint(os.environ.get('PYTHONPATH'), os.environ.get('KEPT'))\n")
    env = {**os.environ, "KEPT": "yes"} if handed else None
    monkeypatch.setenv("KEPT", "yes")
    done = run([str(told)], cwd=tmp_path, limit_s=30, log=tmp_path / "told.log", env=env)
    assert done.output.split() == ["None", "yes"]
    assert os.environ["PYTHONPATH"] == str(tmp_path / "engine-src")


def test_a_program_runs_niced_in_the_engine_s_group(tmp_path):
    from limite_kernel.programs import run

    told = script(tmp_path / "told", "import os\nprint(os.nice(0), os.getpgrp())\n")
    done = run([str(told)], cwd=tmp_path, limit_s=30, log=tmp_path / "told.log")
    niced, group = done.output.split()
    assert int(niced) == min(os.nice(0) + 10, 19)
    # The host ends the engine's group at a quit, so what the engine runs has to be in it.
    assert int(group) == os.getpgrp()


def test_a_program_past_its_limit_goes_with_what_it_started(tmp_path):
    from limite_kernel.programs import run

    slow = script(
        tmp_path / "slow",
        "import subprocess, time\nchild = subprocess.Popen(['sleep', '60'])\nprint(child.pid, flush=True)\ntime.sleep(60)\n",
    )
    started = time.monotonic()
    done = run([str(slow)], cwd=tmp_path, limit_s=1.0, log=tmp_path / "slow.log")
    assert done.timed_out
    assert time.monotonic() - started < 15
    grandchild = int(done.output.split()[0])
    for _ in range(50):
        if not (living := alive(grandchild)):
            break
        time.sleep(0.1)
    assert not living


def a_mac(monkeypatch, ps) -> None:
    """As on a Mac, which has no /proc, with `ps` standing for its own."""
    monkeypatch.setattr(programs.sys, "platform", "darwin")
    monkeypatch.setattr(programs, "PS", str(ps))


def test_on_a_mac_ps_says_what_a_program_started(tmp_path, monkeypatch):
    asked = tmp_path / "asked"
    # Columns as macOS pads them. 101 is a child of 100, 102 of 101, and 200 of neither.
    ps = script(
        tmp_path / "ps",
        f"import sys\nopen({str(asked)!r}, 'w').write(' '.join(sys.argv[1:]))\n"
        "print('    1     0\\n  100     1\\n  102   101\\n  101   100\\n  200     1')\n",
    )
    a_mac(monkeypatch, ps)
    assert sorted(programs._descendants(100)) == [101, 102]
    assert asked.read_text() == "-A -o pid=,ppid="


@pytest.mark.parametrize("body", [None, "import time\ntime.sleep(60)\n"], ids=["that is not there", "that hangs"])
def test_on_a_mac_a_program_past_its_limit_is_ended_with_a_ps(tmp_path, monkeypatch, body):
    ps = tmp_path / "ps"
    if body is not None:
        script(ps, body)
    slow = script(tmp_path / "slow", "import os, time\nprint(os.getpid(), flush=True)\ntime.sleep(60)\n")
    a_mac(monkeypatch, ps)
    monkeypatch.setattr(programs, "PS_S", 0.5)
    started = time.monotonic()
    done = programs.run([str(slow)], cwd=tmp_path, limit_s=1.0, log=tmp_path / "slow.log")
    assert done.timed_out
    assert time.monotonic() - started < 15
    monkeypatch.undo()
    assert not alive(int(done.output.split()[0]))


def test_on_a_mac_a_ps_that_fails_is_never_read_as_a_process_that_is_gone(tmp_path, monkeypatch):
    ps = script(tmp_path / "ps", "import sys\nsys.stderr.write('ps: no such option\\n')\nsys.exit(1)\n")
    a_mac(monkeypatch, ps)
    monkeypatch.setitem(globals(), "PS", str(ps))
    with pytest.raises(RuntimeError, match="no such option"):
        alive(os.getpid())


@pytest.mark.parametrize(("code", "said"), [(1, ""), (0, "  Z  ")], ids=["not there", "waiting to be reaped"])
def test_on_a_mac_a_process_is_gone_when_ps_says_so(tmp_path, monkeypatch, code, said):
    ps = script(tmp_path / "ps", f"import sys\nprint({said!r})\nsys.exit({code})\n")
    a_mac(monkeypatch, ps)
    monkeypatch.setitem(globals(), "PS", str(ps))
    assert not alive(os.getpid())


def test_on_a_mac_a_line_of_ps_that_is_no_pair_is_passed_over(tmp_path, monkeypatch):
    # A blank line, a warning of two words and one of many, and a half pair, among good pairs.
    ps = script(
        tmp_path / "ps",
        "print('  100     1\\n\\nps: warning\\nps: something went wrong\\n  101   100\\n  300\\n  102   x\\n  102   101')\n",
    )
    a_mac(monkeypatch, ps)
    assert sorted(programs._descendants(100)) == [101, 102]


def test_on_a_mac_a_line_of_ps_that_is_no_utf_8_is_passed_over(tmp_path, monkeypatch):
    ps = script(
        tmp_path / "ps",
        "import sys\nsys.stdout.buffer.write(b'ps: \\xff\\n  101   100\\n')\n",
    )
    a_mac(monkeypatch, ps)
    assert programs._descendants(100) == [101]


def test_on_a_mac_a_program_past_its_limit_goes_though_ps_says_more_than_pairs(tmp_path, monkeypatch):
    slow = script(
        tmp_path / "slow",
        "import os, subprocess, time\nchild = subprocess.Popen(['sleep', '60'])\n"
        f"open({str(tmp_path / 'pairs')!r}, 'w').write(f'\\nps: warning\\n{{child.pid}} {{os.getpid()}}\\n')\n"
        "print(os.getpid(), child.pid, flush=True)\ntime.sleep(60)\n",
    )
    ps = script(tmp_path / "ps", f"print(open({str(tmp_path / 'pairs')!r}).read())\n")
    a_mac(monkeypatch, ps)
    done = programs.run([str(slow)], cwd=tmp_path, limit_s=1.0, log=tmp_path / "slow.log")
    assert done.timed_out
    monkeypatch.undo()
    for pid in map(int, done.output.split()):
        for _ in range(50):
            if not (living := alive(pid)):
                break
            time.sleep(0.1)
        assert not living


def test_gmsh_s_own_line_without_its_colours():
    output = "Info    : Reading\n\x1b[31;1m**** ERR StepFile : Incorrect syntax    ****\x1b[0m\nError   : Could not read file 'part.step'\nInfo    : Stopped\n"
    assert mesh.last_line_of(output) == "Error   : Could not read file 'part.step'"
    assert mesh.last_line_of("gmsh: error while loading shared libraries: libGLU.so.1\n") == "gmsh: error while loading shared libraries: libGLU.so.1"


@pytest.mark.gmsh
def test_gmsh_says_its_version():
    version, problem = mesh.gmsh_version()
    assert version.startswith("4.") and problem is None


@pytest.mark.gmsh
def test_a_cube_meshes_into_second_order_tetrahedra(tmp_path, fixtures):
    made = mesh.make_mesh(fixtures / "cube.step", tmp_path, 2.0, 180, tmp_path / "run.log")
    assert made.tets.shape[1] == 10 and len(made.tets) > 100
    assert sorted(made.surfaces) == [1, 2, 3, 4, 5, 6]


@pytest.mark.gmsh
@pytest.mark.parametrize(("name", "line"), [("sheet.step", None), ("bad.step", "Could not read file")])
def test_a_step_that_is_no_solid(tmp_path, fixtures, name, line):
    step = fixtures / name
    if not step.exists():
        step = tmp_path / name
        step.write_text("not a STEP file\n")
    with pytest.raises(EngineError) as error:
        mesh.make_mesh(step, tmp_path, 2.0, 180, tmp_path / "run.log")
    assert (error.value.code, error.value.stage) == ("mesh", "mesh")
    assert "Try mesh_mm 1.0, or check the part with torno's checks" in error.value.message
    # gmsh's own last line is in the words.
    assert (line or "gmsh made no tetrahedron") in error.value.message
