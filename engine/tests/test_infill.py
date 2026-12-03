"""Infill: which elements are skin and which core, what the core is made of, and what it is held to."""

import numpy as np
import pytest

from conftest import a_job
from limite_kernel import mesh
from limite_kernel.deck import deck_text
from limite_kernel.events import EngineError
from limite_kernel.faces import _distance_to_flat
from limite_kernel.infill import PATTERN_FACTOR, core_material, core_nodes, core_of, skin_elements
from limite_kernel.job import Infill, Layers, Material, Print, read_job
from limite_kernel.mesh import Mesh
from limite_kernel.results import estimate, governing
from test_cantilever import printed_petg, solve_beam

DOWN = (0.0, 0.0, -1.0)


def a_print(walls=1.2, top_bottom=0.8, percent=20.0, pattern="gyroid") -> Print:
    return Print(walls_mm=walls, top_bottom_mm=top_bottom, infill=Infill(percent=percent, pattern=pattern))


def printed(of: Print | None = None) -> Material:
    return Material(
        name="PETG", e_mpa=2000.0, poisson=0.35, density=1.27e-9, limit_mpa=50.0, limit_is="yield",
        down=DOWN, layers=Layers(e_z_mpa=1000.0, pull_z_mpa=20.0, shear_z_mpa=15.0), print=of,
    )


def after(text: str, keyword: str) -> list[str]:
    """The lines under a keyword line, up to the next one."""
    lines = text.splitlines()
    start = lines.index(keyword) + 1
    end = next((i for i in range(start, len(lines)) if lines[i].startswith("*")), len(lines))
    return lines[start:end]


def test_what_each_pattern_is_worth():
    assert PATTERN_FACTOR == {
        "gyroid": 1.0, "cubic": 1.0, "grid": 0.9, "triangles": 0.9, "honeycomb": 0.95, "lines": 0.6, "concentric": 0.6, "other": 0.6,
    }


def centres(made: Mesh) -> np.ndarray:
    return made.nodes[made.tets[:, :4]].mean(axis=1)


@pytest.mark.parametrize(
    ("down", "walls", "top_bottom", "axis"),
    [
        (DOWN, 2.0, 2.0, 2),
        (DOWN, 0.7, 3.0, 2),
        (DOWN, 3.0, 0.7, 2),
        ((0.0, 0.0, 1.0), 0.7, 3.0, 2),
        # Standing on a side, the top and the bottom are the faces across x.
        ((1.0, 0.0, 0.0), 0.7, 3.0, 0),
        # 30 degrees off: the faces across z are still the nearer to flat on the bed.
        ((0.5, 0.0, -0.866025403784), 0.7, 3.0, 2),
    ],
)
def test_a_cube_s_elements_split_into_skin_and_core_by_distance(cube, down, walls, top_bottom, axis):
    at = centres(cube)
    to_side = np.minimum(at, 10 - at)
    flat = to_side[:, axis] < top_bottom
    upright = np.delete(to_side, axis, axis=1).min(axis=1) < walls
    expected = flat | upright
    skin = skin_elements(cube, down, a_print(walls, top_bottom))
    assert expected.any() and not expected.all()
    assert skin.tolist() == expected.tolist()


def test_no_top_or_bottom_is_walls_alone(cube):
    at = centres(cube)
    skin = skin_elements(cube, DOWN, a_print(walls=2.0, top_bottom=0.0))
    assert skin.tolist() == (np.minimum(at, 10 - at)[:, :2].min(axis=1) < 2.0).tolist()


def test_walls_thicker_than_the_part_make_it_all_skin(cube):
    assert skin_elements(cube, DOWN, a_print(walls=20.0, top_bottom=20.0)).all()


@pytest.mark.parametrize("thickness", [0.3, 1.1, 2.5, 6.0])
def test_on_a_curved_part_the_split_is_that_of_every_triangle_measured(fixtures, thickness):
    """The KD tree only narrows what is measured: the split is the same as measuring each centre to each triangle."""
    made = mesh.read_msh(fixtures / "plate.msh")
    six = np.vstack(list(made.surfaces.values()))
    flat = made.nodes[np.vstack([six[:, corners] for corners in ([0, 3, 5], [3, 1, 4], [5, 4, 2], [3, 4, 5])])]
    expected = [_distance_to_flat(flat, centre) < thickness for centre in centres(made)]
    assert skin_elements(made, DOWN, a_print(walls=thickness, top_bottom=thickness)).tolist() == expected


def test_a_core_of_20_percent_gyroid_is_a_fifth_as_stiff_and_as_strong():
    core = core_material(printed(a_print(percent=20, pattern="gyroid")))
    assert (core.e_mpa, core.limit_mpa) == (pytest.approx(400), pytest.approx(10))
    assert (core.layers.e_z_mpa, core.layers.pull_z_mpa, core.layers.shear_z_mpa) == (pytest.approx(200), pytest.approx(4), pytest.approx(3))
    assert core.density == pytest.approx(0.2 * 1.27e-9)
    assert (core.poisson, core.down, core.limit_is) == (0.35, DOWN, "yield")


@pytest.mark.parametrize("pattern", PATTERN_FACTOR)
def test_the_pattern_s_factor_takes_from_stiffness_and_strength_and_not_from_the_weight(pattern):
    core = core_material(printed(a_print(percent=50, pattern=pattern)))
    assert core.e_mpa == pytest.approx(2000 * 0.5 * PATTERN_FACTOR[pattern])
    assert core.layers.pull_z_mpa == pytest.approx(20 * 0.5 * PATTERN_FACTOR[pattern])
    assert core.density == pytest.approx(0.5 * 1.27e-9)


def test_an_empty_core_keeps_next_to_nothing_so_that_it_can_still_be_solved():
    core = core_material(printed(a_print(percent=0)))
    assert 0 < core.e_mpa < 2000 * 0.001
    assert core.layers.e_z_mpa / core.e_mpa == pytest.approx(0.5)
    assert 0 < core.density < 1.27e-9 * 0.001


def two_tets() -> Mesh:
    """Two tetrahedra that share a side: nodes 0 to 9 and, of the second, 1 to 3 and 10 to 13."""
    return Mesh(nodes=np.arange(42, dtype=float).reshape(14, 3), tets=np.array([list(range(10)), [1, 2, 3, 10, 5, 9, 8, 11, 12, 13]]), surfaces={})


def test_a_node_is_of_the_core_when_no_skin_element_has_it():
    found = core_nodes(two_tets(), np.array([True, False]))
    assert np.flatnonzero(found).tolist() == [10, 11, 12, 13]
    assert not core_nodes(two_tets(), np.array([True, True])).any()
    assert core_nodes(two_tets(), np.array([False, False])).all()


def deck(material, skin) -> str:
    core = (np.array(skin), core_material(material))
    return deck_text(two_tets(), fixed=np.array([0]), loads={}, material=material, core=core)


def test_the_deck_has_two_element_sets_and_two_materials():
    text = deck(printed(a_print(percent=20)), [True, False])
    assert after(text, "*ELSET, ELSET=SKIN") == ["1"]
    assert after(text, "*ELSET, ELSET=CORE") == ["2"]
    lines = text.splitlines()
    skin, core = lines.index("*MATERIAL, NAME=SKIN"), lines.index("*MATERIAL, NAME=CORE")
    assert lines[skin + 2].startswith("2000, 2000, 1000, ") and lines[core + 2].startswith("400, 400, 200, ")
    assert [lines[i + 1] for i, line in enumerate(lines) if line == "*DENSITY"] == ["1.27e-09", "2.54e-10"]
    assert [line for line in lines if line.startswith("*SOLID SECTION")] == [
        "*SOLID SECTION, ELSET=SKIN, MATERIAL=SKIN, ORIENTATION=LAYERS",
        "*SOLID SECTION, ELSET=CORE, MATERIAL=CORE, ORIENTATION=LAYERS",
    ]
    assert lines.count("*ORIENTATION, NAME=LAYERS, SYSTEM=RECTANGULAR") == 1
    assert "NAME=PART" not in text


@pytest.mark.parametrize(("skin", "stiffness"), [([True, True], "2000, "), ([False, False], "400, ")])
def test_a_part_all_skin_or_all_core_has_one_material_and_no_empty_set(skin, stiffness):
    text = deck(printed(a_print(percent=20)), skin)
    assert "ELSET=SKIN" not in text and "ELSET=CORE" not in text
    assert "*SOLID SECTION, ELSET=EALL, MATERIAL=PART, ORIENTATION=LAYERS" in text.splitlines()
    assert after(text, "*ELASTIC, TYPE=ENGINEERING CONSTANTS")[0].startswith(stiffness)


def state(**of) -> list[float]:
    return [float(of.get(key, 0)) for key in ("xx", "yy", "zz", "xy", "yz", "zx")]


NODES = np.array([[0, 0, 0], [1, 0, 0], [2, 0, 0]], dtype=float)


def test_a_node_of_the_core_is_held_to_the_core_s_limits():
    material = printed(a_print(percent=20))
    # Von Mises 20 in the skin is 0.4 of 50. 8 in the core is 0.8 of 10.
    stress = np.array([state(xx=20), state(xx=8), state(xx=1)])
    found = governing(NODES, stress, material, core_nodes=np.array([False, True, False]), core=core_material(material))
    assert (found.governs, found.stress_mpa, found.at) == ("von Mises", pytest.approx(8), [1.0, 0.0, 0.0])
    assert (found.limit_mpa, found.factor) == (pytest.approx(10), pytest.approx(1.25))


def test_a_pull_between_the_core_s_layers_is_held_to_the_core_s_pull():
    material = printed(a_print(percent=20))
    stress = np.array([state(xx=10), state(zz=3), state(xx=1)])
    found = governing(NODES, stress, material, core_nodes=np.array([False, True, False]), core=core_material(material))
    assert (found.governs, found.limit_mpa, found.factor) == ("pull between layers", pytest.approx(4), pytest.approx(4 / 3))


def test_a_node_the_skin_shares_is_held_to_the_solid_s_limits():
    material = printed(a_print(percent=20))
    stress = np.array([state(xx=20), state(xx=8), state(xx=1)])
    found = governing(NODES, stress, material, core_nodes=np.array([False, False, False]), core=core_material(material))
    assert (found.stress_mpa, found.limit_mpa) == (pytest.approx(20), 50.0)


def test_an_empty_core_is_held_to_nothing():
    """At 0 % there is nothing in the core to give way."""
    material = printed(a_print(percent=0))
    stress = np.array([state(xx=20), state(xx=8), state(xx=1)])
    found = governing(NODES, stress, material, core_nodes=np.array([False, True, False]), core=None)
    assert (found.stress_mpa, found.limit_mpa, found.at) == (pytest.approx(20), 50.0, [0.0, 0.0, 0.0])


def test_the_estimate_says_how_the_infill_was_taken():
    base = "printed in layers, -z on the bed; layer strengths are typical values for PETG, not of this printer"
    assert estimate(printed()) == base
    assert estimate(printed(a_print(percent=20))) == f"{base}; infill 20% gyroid taken as an even, weaker core"
    assert estimate(printed(a_print(percent=12.5, pattern="lines"))).endswith("; infill 12.5% lines taken as an even, weaker core")


PRINT = {"walls_mm": 1.2, "top_bottom_mm": 0.8, "infill": {"percent": 20, "pattern": "gyroid"}}
LAYERED = {**a_job()["material"], "kind": "layered", "down": [0, 0, -1], "layers": {"e_z_mpa": 1087, "pull_z_mpa": 13.4, "shear_z_mpa": 7.7}}


def test_a_job_with_a_print_reads(write_job):
    assert read_job(write_job(a_job(material={**LAYERED, "print": PRINT}))).material.print == a_print()
    # Without one the part is solid all through.
    assert read_job(write_job(a_job(material=LAYERED))).material.print is None


@pytest.mark.parametrize(
    ("material", "words"),
    [
        ({**LAYERED, "print": []}, "material.print must be an object"),
        ({**LAYERED, "print": {**PRINT, "walls_mm": 0}}, "material.print.walls_mm must be a number over 0"),
        ({**LAYERED, "print": {**PRINT, "top_bottom_mm": -1}}, "material.print.top_bottom_mm must be a number of at least 0"),
        ({**LAYERED, "print": {"walls_mm": 1.2, "top_bottom_mm": 0.8}}, "material.print.infill must be an object"),
        ({**LAYERED, "print": {**PRINT, "infill": {"percent": 101, "pattern": "gyroid"}}}, "material.print.infill.percent must be a number from 0 to 100"),
        ({**LAYERED, "print": {**PRINT, "infill": {"percent": float("nan"), "pattern": "gyroid"}}}, "material.print.infill.percent must be a number from 0 to 100"),
        ({**LAYERED, "print": {**PRINT, "infill": {"percent": 20, "pattern": "waves"}}}, "material.print.infill.pattern must be one of gyroid, cubic, grid"),
        ({**LAYERED, "print": {**PRINT, "infill": {"percent": 20, "pattern": ["grid"]}}}, "material.print.infill.pattern must be one of"),
        ({**a_job()["material"], "print": PRINT}, 'material.print is of a material that is "layered"'),
    ],
)
def test_what_a_print_may_not_say(write_job, material, words):
    with pytest.raises(EngineError) as error:
        read_job(write_job(a_job(material=material)))
    assert error.value.code == "job"
    assert words in error.value.message


@pytest.mark.gmsh
@pytest.mark.ccx
def test_the_cantilever_bends_more_at_20_percent_infill_than_at_100(tmp_path, write_job):
    def solved(name, infill=None):
        material = printed_petg([0, 0, -1])
        if infill is not None:
            material["print"] = {"walls_mm": 1.2, "top_bottom_mm": 0.8, "infill": {"percent": infill, "pattern": "gyroid"}}
        return solve_beam(tmp_path, write_job, force=[0, 0, -100], material=material, name=name)[1][-1]["result"]

    solid, full, fifth, empty = solved("solid"), solved("full", 100), solved("fifth", 20), solved("empty", 0)
    # At 100 % of a gyroid the core is the solid, so two materials solve as one.
    assert full["deflection"]["max_mm"] == pytest.approx(solid["deflection"]["max_mm"], rel=1e-3)
    assert full["stress"]["max_mpa"] == pytest.approx(solid["stress"]["max_mpa"], rel=1e-3)
    assert empty["deflection"]["max_mm"] > fifth["deflection"]["max_mm"] > 1.1 * full["deflection"]["max_mm"]
    assert empty["factor"] < fifth["factor"] < full["factor"]
    assert fifth["estimate"].endswith("; infill 20% gyroid taken as an even, weaker core")
    # The outside of a beam in bending is its most strained, and it is skin: it governs, at the solid's own limit,
    # and not a node where the two stiffnesses meet.
    for result in (fifth, empty):
        assert result["limit"] == solid["limit"] and result["governs"] == solid["governs"]


def test_a_part_with_an_empty_core_and_no_skin_is_refused(cube):
    # A skin far thinner than the mesh holds none of its elements.
    material = printed(a_print(walls=1e-6, top_bottom=0, percent=0))
    with pytest.raises(EngineError) as error:
        core_of(cube, material)
    assert error.value.code == "mesh"
    assert error.value.message == "The infill is 0% and no element of the mesh lies within the walls: set mesh_mm finer"


def test_what_has_no_print_has_no_core(cube):
    assert core_of(cube, printed()) is None
