"""Reading and checking ``job.json``. All of it is held to its shape before anything runs."""

import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from . import PROTOCOL
from .events import EngineError
from .infill import PATTERN_FACTOR

Vec3 = tuple[float, float, float]


@dataclass(frozen=True)
class FaceMesh:
    """The flat triangles torno draws a face with: mm, in the part's frame."""

    #: (N, 3).
    positions: np.ndarray
    #: (M, 3), places in `positions`.
    triangles: np.ndarray


@dataclass(frozen=True)
class Face:
    """A referenced face as torno tells it: mm, in the part's frame."""

    type: str
    area: float
    #: Of a plane, the centre of its area. Of any other face torno gives a point on it.
    centre: Vec3
    normal: Vec3 | None = None
    mesh: FaceMesh | None = None


@dataclass(frozen=True)
class Fixed:
    name: str
    faces: tuple[str, ...]


@dataclass(frozen=True)
class Load:
    """One of a force (N), a pressure (MPa, into the part when over 0) and gravity, which is on the whole part and
    names no face."""

    name: str
    force_n: Vec3 | None
    faces: tuple[str, ...]
    pressure_mpa: float | None = None
    gravity: bool = False


@dataclass(frozen=True)
class Infill:
    percent: float
    pattern: str


@dataclass(frozen=True)
class Print:
    """How a part printed in layers is filled: a solid skin, `walls_mm` thick at its sides and `top_bottom_mm` at the
    faces that lie flat, and a core of infill within."""

    walls_mm: float
    top_bottom_mm: float
    infill: Infill


@dataclass(frozen=True)
class Layers:
    """What is different across the layers of a print: its stiffness there, the pull that parts two layers and the shear
    that slides one on the next. MPa."""

    e_z_mpa: float
    pull_z_mpa: float
    shear_z_mpa: float


@dataclass(frozen=True)
class Material:
    """MPa, and tonne/mm³ for the density. One printed in layers has `down` and `layers`, an even one neither: its other
    numbers are then those within a layer."""

    name: str
    e_mpa: float
    poisson: float
    density: float
    limit_mpa: float
    limit_is: str
    #: The way to the bed, a unit vector in the part's frame. The print grew the other way.
    down: Vec3 | None = None
    layers: Layers | None = None
    #: Of a layered one that is not solid all through.
    print: Print | None = None


@dataclass(frozen=True)
class Job:
    step: Path
    faces: dict[str, Face]
    fixed: tuple[Fixed, ...]
    loads: tuple[Load, ...]
    material: Material
    size_mm: float
    most_elements: int
    threads: int
    run_s: float
    #: The way gravity pulls, a unit vector in the part's frame: the project's -z. Said when a load is of gravity.
    down_g: Vec3 | None = None


def _bad(message: str) -> EngineError:
    return EngineError("job", message, "mesh")


def _object(value: Any, what: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise _bad(f"{what} must be an object")
    return value


def _list(value: Any, what: str) -> list[Any]:
    if not isinstance(value, list):
        raise _bad(f"{what} must be a list")
    return value


def _text(value: Any, what: str) -> str:
    if not isinstance(value, str) or not value:
        raise _bad(f"{what} must be a string, not empty")
    return value


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _over_zero(value: Any, what: str) -> float:
    if not _is_number(value) or value <= 0:
        raise _bad(f"{what} must be a number over 0")
    return float(value)


def _count(value: Any, what: str) -> int:
    if not isinstance(value, int) or isinstance(value, bool) or value < 1:
        raise _bad(f"{what} must be a whole number of at least 1")
    return value


def _vector(value: Any, message: str) -> Vec3:
    if not isinstance(value, list) or len(value) != 3 or not all(_is_number(one) for one in value):
        raise _bad(message)
    return (float(value[0]), float(value[1]), float(value[2]))


def _face_mesh(ref: str, value: Any) -> FaceMesh:
    wrong = _bad(f"the mesh of {ref} must have positions, three finite numbers a vertex, and triangles, three vertex numbers each, with some area")
    if not isinstance(value, dict):
        raise wrong
    positions, triangles = value.get("positions"), value.get("triangles")
    for numbers in (positions, triangles):
        if not isinstance(numbers, list) or not numbers or len(numbers) % 3:
            raise wrong
    if not all(_is_number(one) for one in positions):
        raise wrong
    count = len(positions) // 3
    if not all(type(one) is int and 0 <= one < count for one in triangles):
        raise wrong
    made = FaceMesh(np.array(positions, dtype=float).reshape(-1, 3), np.array(triangles).reshape(-1, 3))
    a, b, c = np.moveaxis(made.positions[made.triangles], 1, 0)
    if not np.linalg.norm(np.cross(b - a, c - a), axis=1).sum() > 0:
        raise wrong
    return made


def _face(ref: str, value: Any) -> Face:
    told = _object(value, f"the face {ref}")
    kind = _text(told.get("type"), f"the type of {ref}")
    normal = None
    if kind == "plane":
        normal = _vector(told.get("normal"), f"the face {ref} is a plane and needs its normal, three numbers")
        if not any(normal):
            raise _bad(f"the normal of {ref} has no length")
    return Face(
        type=kind,
        area=_over_zero(told.get("area"), f"the area of {ref}"),
        centre=_vector(told.get("centre"), f"the centre of {ref} must be three finite numbers"),
        normal=normal,
        mesh=None if told.get("mesh") is None else _face_mesh(ref, told["mesh"]),
    )


def _named(value: Any, what: str, faces: dict[str, Face]) -> tuple[dict[str, Any], str, tuple[str, ...]]:
    told = _object(value, f"each {what}")
    name = _text(told.get("name"), f"the name of each {what}")
    refs = _list(told.get("faces", []), f"the faces of the {what} {name}")
    if not refs:
        raise _bad(f"the {what} {name} names no face")
    for ref in refs:
        if not isinstance(ref, str) or ref not in faces:
            raise _bad(f"the {what} {name} names {ref}, which faces does not list")
    return told, name, tuple(dict.fromkeys(refs))


_KINDS = ("force_n", "pressure_mpa", "gravity")


def _load(value: Any, faces: dict[str, Face]) -> Load:
    told = _object(value, "each load")
    name = _text(told.get("name"), "the name of each load")
    kinds = [kind for kind in _KINDS if kind in told]
    if len(kinds) != 1:
        raise _bad(f"the load {name} must have one of force_n, pressure_mpa and gravity")
    (kind,) = kinds
    if kind == "gravity":
        if told["gravity"] is not True:
            raise _bad(f"the load {name}: gravity must be true")
        if told.get("faces"):
            raise _bad(f"the load {name} is of gravity, which is on the whole part and names no face")
        return Load(name, None, (), gravity=True)
    _, _, refs = _named(told, "load", faces)
    if kind == "pressure_mpa":
        pressure = told["pressure_mpa"]
        if not _is_number(pressure) or pressure == 0:
            raise _bad(f"the load {name} needs pressure_mpa as a number that is not 0, in MPa")
        return Load(name, None, refs, pressure_mpa=float(pressure))
    force = _vector(told["force_n"], f"the load {name} needs force_n as three finite numbers, in N")
    if not any(force):
        raise _bad(f"the load {name} has a force of 0 N")
    return Load(name, force, refs)


#: How far from 1 the length of a way down may be: it comes rounded.
_UNIT = 1e-3


def _down(value: Any, what: str) -> Vec3:
    message = f"{what} must be three finite numbers, a unit vector"
    down = _vector(value, message)
    length = math.hypot(*down)
    if abs(length - 1) > _UNIT:
        raise _bad(message)
    return (down[0] / length, down[1] / length, down[2] / length)


def _layers(value: Any, e_mpa: float, poisson: float) -> Layers:
    told = _object(value, "material.layers")
    layers = Layers(**{key: _over_zero(told.get(key), f"material.layers.{key}") for key in ("e_z_mpa", "pull_z_mpa", "shear_z_mpa")})
    # With the Poisson's ratios across the layers the deck gives them (`engineering_constants`), a material gives way to
    # every load only while this is over 0. CalculiX would solve one that does not, and answer nonsense.
    if not 1 - poisson - 2 * poisson**2 * (layers.e_z_mpa / e_mpa) ** 3 > 0:
        raise _bad(f"no material has these stiffnesses: material.layers.e_z_mpa is too far over material.e_mpa ({e_mpa:g} MPa)")
    return layers


def _print(value: Any) -> Print:
    told = _object(value, "material.print")
    walls = _over_zero(told.get("walls_mm"), "material.print.walls_mm")
    top_bottom = told.get("top_bottom_mm")
    if not _is_number(top_bottom) or top_bottom < 0:
        raise _bad("material.print.top_bottom_mm must be a number of at least 0")
    infill = _object(told.get("infill"), "material.print.infill")
    percent = infill.get("percent")
    if not _is_number(percent) or not 0 <= percent <= 100:
        raise _bad("material.print.infill.percent must be a number from 0 to 100")
    pattern = infill.get("pattern")
    if not isinstance(pattern, str) or pattern not in PATTERN_FACTOR:
        raise _bad(f"material.print.infill.pattern must be one of {', '.join(PATTERN_FACTOR)}")
    return Print(walls, float(top_bottom), Infill(float(percent), pattern))


def _material(value: Any) -> Material:
    told = _object(value, "material")
    kind = told.get("kind")
    if kind not in ("even", "layered"):
        raise _bad('material.kind must be "even" or "layered"')
    poisson = told.get("poisson")
    if not _is_number(poisson) or not -1 < poisson < 0.5:
        raise _bad("material.poisson must be a number over -1 and under 0.5")
    e_mpa = _over_zero(told.get("e_mpa"), "material.e_mpa")
    printed = {}
    if kind == "layered":
        printed = {"down": _down(told.get("down"), "material.down"), "layers": _layers(told.get("layers"), e_mpa, float(poisson))}
    if told.get("print") is not None:
        if kind != "layered":
            raise _bad('material.print is of a material that is "layered"')
        printed["print"] = _print(told["print"])
    return Material(
        name=_text(told.get("name"), "material.name"),
        e_mpa=e_mpa,
        poisson=float(poisson),
        density=_over_zero(told.get("density"), "material.density"),
        limit_mpa=_over_zero(told.get("limit_mpa"), "material.limit_mpa"),
        limit_is=_text(told.get("limit_is"), "material.limit_is"),
        **printed,
    )


def read_job(path: Path) -> Job:
    try:
        told = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise _bad(f"the job cannot be read: {error}") from None
    told = _object(told, "the job")
    if told.get("protocol") != PROTOCOL:
        raise _bad(f"the job is of protocol {told.get('protocol')}; this engine speaks {PROTOCOL}")
    step = Path(_text(told.get("step"), "step"))
    if not step.is_absolute():
        raise _bad("step must be the whole path of the part's STEP file")

    faces = {ref: _face(ref, value) for ref, value in _object(told.get("faces"), "faces").items()}
    fixed = []
    for value in _list(told.get("fixed"), "fixed"):
        _, name, refs = _named(value, "fixed set", faces)
        fixed.append(Fixed(name, refs))
    if not fixed:
        raise _bad("nothing is held fixed: a study needs at least one fixed set")
    loads = tuple(_load(value, faces) for value in _list(told.get("loads"), "loads"))
    if not loads:
        raise _bad("nothing pushes on the part: a study needs at least one load")
    weights = sum(load.gravity for load in loads)
    # CalculiX would take the second in place of the first.
    if weights > 1:
        raise _bad("gravity is given twice: a study has one load of it at most")
    down_g = None
    if weights or told.get("down_g") is not None:
        down_g = _down(told.get("down_g"), "down_g")

    mesh = _object(told.get("mesh"), "mesh")
    return Job(
        step=step,
        faces=faces,
        fixed=tuple(fixed),
        loads=loads,
        material=_material(told.get("material")),
        size_mm=_over_zero(mesh.get("size_mm"), "mesh.size_mm"),
        most_elements=_count(mesh.get("most_elements"), "mesh.most_elements"),
        threads=_count(told.get("threads"), "threads"),
        run_s=_over_zero(told.get("run_s"), "run_s"),
        down_g=down_g,
    )
