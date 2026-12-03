import json
import stat
import subprocess
import sys
import tempfile

import pytest

from conftest import a_job
from limite_kernel import __main__ as engine
from limite_kernel.events import EngineError


def run(*args, cwd=None, env=None):
    done = subprocess.run([sys.executable, "-m", "limite_kernel", *args], capture_output=True, text=True, cwd=cwd, env=env, timeout=120)
    return done.returncode, [json.loads(line) for line in done.stdout.splitlines()]


def everything_under(folder):
    return sorted(str(path.relative_to(folder)) for path in folder.rglob("*"))


def test_ping():
    assert run("ping") == (0, [{"engine": "limite-kernel", "version": "0.1.0", "protocol": 1}])


def test_materials_is_the_table():
    from limite_kernel.materials import table

    assert run("materials") == (0, [table()])


def test_versions_always_answers(tmp_path):
    import os

    code, (told,) = run("versions", env={**os.environ, "PATH": str(tmp_path)})
    assert code == 0
    assert set(told) == {"gmsh", "ccx", "problems"}
    assert told["ccx"] is None and "was not found" in told["problems"]["ccx"]
    # gmsh is the one in the environment, whatever PATH says.
    assert ("gmsh" in told["problems"]) == (told["gmsh"] is None)


def test_a_broken_job_ends_with_why_and_writes_nothing_outside_out(tmp_path):
    work = tmp_path / "work"
    work.mkdir()
    (work / "job.json").write_text(json.dumps(a_job(fixed=[])))
    before = everything_under(tmp_path)
    code, lines = run("solve", "--job", str(work / "job.json"), "--out", str(work / "out"), cwd=work)
    assert code == 1
    assert lines[-1] == {"ok": False, "error": {"code": "job", "message": "nothing is held fixed: a study needs at least one fixed set", "stage": "mesh"}}
    assert [path for path in everything_under(tmp_path) if path not in before and not path.startswith("work/out")] == []


@pytest.mark.parametrize("args", [[], ["fly"], ["solve"], ["solve", "--job", "x"]])
def test_an_op_that_is_none(args):
    code, lines = run(*args)
    assert code == 1
    assert lines[-1]["ok"] is False and lines[-1]["error"]["code"] == "usage"


def test_a_fault_of_the_engine_s_own_still_ends_in_a_line(monkeypatch, capsys, tmp_path, write_job):
    def broken(*_):
        raise KeyError("oops")

    monkeypatch.setattr(engine, "solve", broken)
    assert engine.main(["solve", "--job", str(write_job(a_job())), "--out", str(tmp_path / "out")]) == 1
    last = json.loads(capsys.readouterr().out.splitlines()[-1])
    assert last["error"]["code"] == "engine" and "oops" in last["error"]["message"]


def test_without_ccx_a_solve_says_so_before_it_meshes(monkeypatch, tmp_path, capsys, write_job):
    monkeypatch.setenv("PATH", str(tmp_path))
    assert engine.main(["solve", "--job", str(write_job(a_job())), "--out", str(tmp_path / "out")]) == 1
    last = json.loads(capsys.readouterr().out.splitlines()[-1])
    assert (last["error"]["code"], last["error"]["stage"]) == ("solve", "solve")
    assert "was not found" in last["error"]["message"]


def test_a_failed_run_keeps_its_log_and_no_deck(monkeypatch, tmp_path, capsys, write_job, cube):
    """The mesh is the fixture's; the CalculiX is a script that refuses."""
    from limite_kernel import mesh

    (tmp_path / "bin").mkdir()
    refusing = tmp_path / "bin" / "ccx"
    refusing.write_text(
        f"#!{sys.executable}\nimport sys\n"
        "if '-v' in sys.argv: print('This is Version 2.22'); raise SystemExit(201)\n"
        "print(' *ERROR in e_c3d: nonpositive jacobian')\nraise SystemExit(201)\n"
    )
    refusing.chmod(refusing.stat().st_mode | stat.S_IXUSR)
    monkeypatch.setenv("PATH", str(tmp_path / "bin"))

    def meshed(step, out, size_mm, limit_s, log):
        log.write_text("".join(f"line {i}\n" for i in range(500)))
        return cube

    monkeypatch.setattr(mesh, "make_mesh", meshed)

    def elsewhere(*_, **__):
        raise AssertionError("a solve writes only into --out: it made a folder of its own")

    monkeypatch.setattr(tempfile, "TemporaryDirectory", elsewhere)
    out = tmp_path / "out"
    assert engine.main(["solve", "--job", str(write_job(a_job())), "--out", str(out)]) == 1
    last = json.loads(capsys.readouterr().out.splitlines()[-1])
    assert last["error"] == {"code": "solve", "message": "*ERROR in e_c3d: nonpositive jacobian", "stage": "solve"}
    assert sorted(path.name for path in out.iterdir()) == ["run.log"]
    log = (out / "run.log").read_text().splitlines()
    assert len(log) == 200 and log[-1].strip() == "*ERROR in e_c3d: nonpositive jacobian"
