"""The run protocol: ``python -m limite_kernel <op> [args]``, one process for each op. The README says it."""

import json
import sys
import time
from pathlib import Path
from typing import Any

import numpy as np

from . import ENGINE, PROTOCOL, VERSION, ccx, events, mesh
from .deck import deck_text, force_shares, pressure_shares
from .events import EngineError, emit, failed, stage
from .faces import match
from .frd import read_frd
from .glb import draw
from .infill import core_nodes, core_of
from .job import Job, read_job
from .materials import table
from .results import RAMP, drawn_scale, estimate, extremes, governing, von_mises

MESH_S = 180
LOG_LINES = 200
USAGE = "usage: python -m limite_kernel ping | versions | materials | solve --job <file> --out <dir>"


def versions() -> dict[str, Any]:
    told: dict[str, Any] = {"gmsh": None, "ccx": None, "problems": {}}
    for name, ask in (("gmsh", mesh.gmsh_version), ("ccx", ccx.ccx_version)):
        told[name], problem = ask()
        if problem:
            told["problems"][name] = problem
    return told


def _keep_the_end(log: Path) -> None:
    if log.is_file():
        lines = log.read_text(errors="replace").splitlines()[-LOG_LINES:]
        log.write_text("".join(f"{line}\n" for line in lines))


def _loads(job: Job, made: mesh.Mesh, surfaces: dict[str, int]) -> dict[int, np.ndarray]:
    on: dict[int, np.ndarray] = {}
    for load in job.loads:
        if load.gravity:  # On every element, so the deck says it of them all.
            continue
        # Two refs may be one surface, which then takes its share once.
        triangles = np.vstack([made.surfaces[number] for number in sorted({surfaces[ref] for ref in load.faces})])
        if load.force_n is not None:
            shares = force_shares(made.nodes, triangles, load.force_n)
        else:
            shares = pressure_shares(made.nodes, triangles, load.pressure_mpa)
        for node, force in shares.items():
            on[node] = on.get(node, 0) + force
    return on


def solve(job: Job, out: Path) -> dict[str, Any]:
    """Meshes, solves and draws one job into `out`. The deck, the mesh and CalculiX's files go when it ends."""
    started = time.monotonic()
    # Asked before the mesh: a computer with no CalculiX is not made to wait for one.
    program = ccx.usable_ccx(out)
    log = out / "run.log"
    log.write_text("")
    try:
        stage("mesh", "Meshing")
        made = mesh.make_mesh(job.step, out, job.size_mm, min(MESH_S, job.run_s), log)
        meshed_s = time.monotonic() - started
        mesh.hold_to(len(made.tets), job.most_elements, job.size_mm)
        surfaces = match(job.faces, made)

        stage("deck", f"Writing the input of {len(made.tets)} elements")
        fixed = np.unique(np.vstack([made.surfaces[surfaces[ref]] for held in job.fixed for ref in held.faces]))
        core = core_of(made, job.material)
        gravity = job.down_g if any(load.gravity for load in job.loads) else None
        deck = deck_text(made, fixed=fixed, loads=_loads(job, made, surfaces), material=job.material, core=core, gravity=gravity)
        (out / "study.inp").write_text(deck)

        stage("solve", "Solving")
        before = time.monotonic()
        ccx.run_ccx(program, out, "study", job.threads, job.run_s - (before - started), job.run_s, log)
        solved_s = time.monotonic() - before

        stage("read", "Reading the results")
        found = read_frd(out / "study.frd", len(made.nodes))
        mises = von_mises(found.stress)
        moved = np.linalg.norm(found.displacement, axis=1)
        # The drawing is of von Mises whatever governs.
        _, (most_mm, at_mm) = extremes(made.nodes, mises, moved)
        held = {}
        if core is not None:
            skin, of_core = core
            # A core of nothing has nothing to give way.
            held = {"core_nodes": core_nodes(made, skin), "core": of_core if job.material.print.infill.percent > 0 else None}
        worst = governing(made.nodes, found.stress, job.material, **held)

        stage("draw", "Drawing")
        diagonal = float(np.linalg.norm(made.nodes.max(axis=0) - made.nodes.min(axis=0)))
        scale = drawn_scale(diagonal, most_mm)
        draw(out, made, mises, found.displacement, scale)
        result = {
            "protocol": PROTOCOL,
            "mesh": {"nodes": len(made.nodes), "elements": len(made.tets), "size_mm": job.size_mm, "seconds": round(meshed_s, 2)},
            "solve": {"seconds": round(solved_s, 2), "threads": job.threads},
            "stress": {"max_mpa": worst.stress_mpa, "at": worst.at},
            "mises_max_mpa": float(mises.max()),
            "deflection": {"max_mm": most_mm, "at": at_mm},
            "limit": {"mpa": worst.limit_mpa, "is": worst.limit_is},
            "factor": worst.factor,
            "governs": worst.governs,
            "estimate": estimate(job.material),
            "drawn_scale": scale,
            "ramp": RAMP,
            "faces": {ref: {"surface": number} for ref, number in surfaces.items()},
        }
        (out / "result.json").write_text(json.dumps(result, allow_nan=False))
        return result
    finally:
        # The deck and all CalculiX made of it, which are large.
        for path in out.glob("study.*"):
            if path.name not in ("study.glb", "study.refs.json"):
                path.unlink()
        for name in ("spooles.out",):
            (out / name).unlink(missing_ok=True)
        _keep_the_end(log)


def _solve_op(args: list[str]) -> int:
    options = dict(zip(args[::2], args[1::2]))
    if len(args) != 4 or set(options) != {"--job", "--out"}:
        failed("usage", USAGE, "mesh")
        return 1
    try:
        job = read_job(Path(options["--job"]))
        out = Path(options["--out"]).resolve()
        out.mkdir(parents=True, exist_ok=True)
        emit({"ok": True, "result": solve(job, out)})
        return 0
    except EngineError as error:
        failed(error.code, error.message, error.stage)
    except Exception as error:  # A fault of the engine's own still ends in a line main can read.
        print(repr(error), file=sys.stderr)
        failed("engine", f"limite's engine failed: {error!r}", events.current)
    return 1


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    op, rest = (args[0], args[1:]) if args else (None, [])
    if op == "ping" and not rest:
        emit({"engine": ENGINE, "version": VERSION, "protocol": PROTOCOL})
    elif op == "versions" and not rest:
        emit(versions())
    elif op == "materials" and not rest:
        emit(table())
    elif op == "solve":
        return _solve_op(rest)
    else:
        failed("usage", USAGE, "mesh")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
