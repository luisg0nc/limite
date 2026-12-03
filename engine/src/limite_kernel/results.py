"""What is made of the results: von Mises, what a printed part's layers are held to, the largest values and where, and
the colours a value is drawn in."""

from dataclasses import dataclass

import numpy as np

from .events import EngineError
from .job import Material

_STOPS = ("#00224e", "#19366f", "#434e6c", "#5c606e", "#747475", "#8f8978", "#ada075", "#d0bb66", "#fee838")
#: Nine stops of a map of the cividis kind, from dark blue to light yellow. It rises evenly in lightness, so it reads
#: without telling red from green.
RAMP = [{"at": i / 8, "colour": colour} for i, colour in enumerate(_STOPS)]

#: The largest displacement is drawn as this share of the part's box diagonal.
DRAWN_SHARE = 0.05


def von_mises(stress: np.ndarray) -> np.ndarray:
    """Of each row: xx, yy, zz, xy, yz, zx."""
    xx, yy, zz, xy, yz, zx = stress.T
    return np.sqrt(((xx - yy) ** 2 + (yy - zz) ** 2 + (zz - xx) ** 2) / 2 + 3 * (xy**2 + yz**2 + zx**2))


def _largest(nodes: np.ndarray, values: np.ndarray) -> tuple[float, list[float]]:
    """The largest of the values, one for each node, with the point of its node."""
    at = int(np.argmax(values))
    return float(values[at]), [round(float(v), 4) + 0.0 for v in nodes[at]]


def extremes(nodes: np.ndarray, mises: np.ndarray, moved: np.ndarray) -> tuple[tuple[float, list[float]], ...]:
    """The largest von Mises and the largest displacement, each with the point of its node."""
    return _largest(nodes, mises), _largest(nodes, moved)


@dataclass(frozen=True)
class Utilisation:
    """One way a part may give way: the stress of it at each node (MPa), and the limit that stress is held to."""

    governs: str
    stress: np.ndarray
    limit_mpa: float
    limit_is: str


def utilisations(stress: np.ndarray, material: Material) -> list[Utilisation]:
    """Von Mises against the material's limit; of a printed one, also the pull across the layers and the shear between
    them, each against its own. `stress` is xx, yy, zz, xy, yz, zx of each node, in the part's frame."""
    found = [Utilisation("von Mises", von_mises(stress), material.limit_mpa, material.limit_is)]
    if material.layers is None:
        return found
    # The normal of the layers' plane: the way the print grew.
    grew = -np.array(material.down)
    tensors = stress[:, [[0, 3, 5], [3, 1, 4], [5, 4, 2]]]
    traction = tensors @ grew
    across = traction @ grew
    sliding = np.linalg.norm(traction - across[:, None] * grew, axis=1)
    return [
        *found,
        # Layers pressed together are not pulled apart.
        Utilisation("pull between layers", np.maximum(across, 0), material.layers.pull_z_mpa, "tensile"),
        Utilisation("shear between layers", sliding, material.layers.shear_z_mpa, "shear"),
    ]


@dataclass(frozen=True)
class Governing:
    """The way that is nearest its limit: its largest stress, where, its limit, and limit over stress."""

    governs: str
    stress_mpa: float
    at: list[float]
    limit_mpa: float
    limit_is: str
    factor: float


def governing(
    nodes: np.ndarray, stress: np.ndarray, material: Material, *, core_nodes: np.ndarray | None = None, core: Material | None = None
) -> Governing:
    """Of all the nodes and all the ways, the highest share of a limit. At an equal share von Mises is said.

    `core_nodes`: of a part with infill, which nodes are of the core alone. They are held to the limits of `core`, and
    to none without it, which is a core of nothing."""
    inside = np.zeros(len(nodes), dtype=bool) if core_nodes is None else core_nodes
    parts = [
        (nodes[where], utilisations(stress[where], of))
        for where, of in ((~inside, material), (inside, core))
        if of is not None and where.any()
    ]
    # Way by way and then part by part, so that of two equal shares the earlier way is said.
    ways = [(of_nodes, one) for each in zip(*([(of_nodes, one) for one in found] for of_nodes, found in parts)) for of_nodes, one in each]
    of_nodes, worst = max(ways, key=lambda way: way[1].stress.max() / way[1].limit_mpa)
    most, at = _largest(of_nodes, worst.stress)
    return Governing(worst.governs, most, at, worst.limit_mpa, worst.limit_is, factor(worst.limit_mpa, most))


_AXES = {(sign * (i == 0), sign * (i == 1), sign * (i == 2)): f"{'+' if sign > 0 else '-'}{'xyz'[i]}" for i in range(3) for sign in (1, -1)}


def estimate(material: Material) -> str | None:
    """Why the result of a printed part is an estimate; none for an even material."""
    if material.layers is None:
        return None
    near = tuple(round(one, 3) + 0.0 for one in material.down)
    down = _AXES.get(near) or f"({', '.join(f'{one:g}' for one in near)})"
    words = f"printed in layers, {down} on the bed; layer strengths are typical values for {material.name}, not of this printer"
    if material.print is None:
        return words
    infill = material.print.infill
    return f"{words}; infill {infill.percent:g}% {infill.pattern} taken as an even, weaker core"


def factor(limit_mpa: float, stress_mpa: float) -> float:
    if not stress_mpa > 0:
        raise EngineError("solve", "nothing is stressed: check that the loads are not all on faces held fixed", "read")
    return limit_mpa / stress_mpa


def colours(values: np.ndarray, most: float) -> np.ndarray:
    """The ramp's colour of each value, 0 to `most`, as sRGB from 0 to 1; between two stops, linear in sRGB."""
    stops = np.array([[int(colour[i : i + 2], 16) / 255 for i in (1, 3, 5)] for colour in _STOPS])
    at = np.clip(values / most if most > 0 else np.zeros_like(values), 0, 1)
    places = [stop["at"] for stop in RAMP]
    return np.stack([np.interp(at, places, stops[:, channel]) for channel in range(3)], axis=1)


def drawn_scale(diagonal: float, largest_mm: float) -> float:
    """What the displacements are drawn times: never less than they are."""
    return max(1.0, DRAWN_SHARE * diagonal / largest_mm) if largest_mm > 0 else 1.0
