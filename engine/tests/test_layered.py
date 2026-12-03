"""A part printed in layers: the job, the deck's material and its orientation, and what the layers are held to."""

import numpy as np
import pytest

from conftest import a_job
from limite_kernel.deck import deck_text, engineering_constants, orientation
from limite_kernel.events import EngineError
from limite_kernel.job import Layers, Material, read_job
from limite_kernel.mesh import Mesh
from limite_kernel.results import estimate, governing, utilisations

AXES = {"+x": (1, 0, 0), "-x": (-1, 0, 0), "+y": (0, 1, 0), "-y": (0, -1, 0), "+z": (0, 0, 1), "-z": (0, 0, -1)}


def layered(down=(0.0, 0.0, -1.0), *, e_z=1000.0, pull=20.0, shear=15.0) -> Material:
    return Material(
        name="PETG", e_mpa=2000.0, poisson=0.35, density=1.27e-9, limit_mpa=50.0, limit_is="yield",
        down=tuple(float(one) for one in down), layers=Layers(e_z_mpa=e_z, pull_z_mpa=pull, shear_z_mpa=shear),
    )


EVEN = Material(name="steel", e_mpa=210000.0, poisson=0.3, density=7.85e-9, limit_mpa=235.0, limit_is="yield")


def after(text: str, keyword: str) -> list[str]:
    """The lines under a keyword line, up to the next one."""
    lines = text.splitlines()
    start = lines.index(keyword) + 1
    end = next((i for i in range(start, len(lines)) if lines[i].startswith("*")), len(lines))
    return lines[start:end]


def deck(material: Material) -> str:
    mesh = Mesh(nodes=np.arange(30, dtype=float).reshape(10, 3), tets=np.arange(10).reshape(1, 10), surfaces={})
    return deck_text(mesh, fixed=np.array([0]), loads={}, material=material)


@pytest.mark.parametrize("down", [*AXES.values(), (0.6, 0.0, -0.8), (-0.57735027, -0.57735027, -0.57735027)])
def test_the_orientation_s_z_is_the_way_the_print_grew(down):
    along, within = (np.array(one) for one in orientation(down))
    for axis in (along, within):
        assert np.linalg.norm(axis) == pytest.approx(1)
    assert along @ within == pytest.approx(0, abs=1e-12)
    # CalculiX's local z is a × b of the two points given.
    np.testing.assert_allclose(np.cross(along, within), -np.array(down), atol=1e-7)


@pytest.mark.parametrize("down", AXES.values())
def test_the_deck_s_orientation_for_each_down(down):
    text = deck(layered(down))
    (line,) = after(text, "*ORIENTATION, NAME=LAYERS, SYSTEM=RECTANGULAR")
    numbers = [float(one) for one in line.split(",")]
    np.testing.assert_allclose(np.cross(numbers[:3], numbers[3:]), [-one for one in down], atol=1e-9)
    assert "*SOLID SECTION, ELSET=EALL, MATERIAL=PART, ORIENTATION=LAYERS" in text.splitlines()


def test_the_constants_are_the_same_in_the_layer_and_their_own_across_it():
    e1, e2, e3, v12, v13, v23, g12, g13, g23 = engineering_constants(layered(e_z=1000.0))
    assert (e1, e2, e3) == (2000.0, 2000.0, 1000.0)
    assert v12 == 0.35
    # Scaled by e_z / e, as the shear moduli across layers are.
    assert v13 == v23 == pytest.approx(0.175)
    assert g12 == pytest.approx(2000 / (2 * 1.35))
    assert g13 == g23 == pytest.approx(1000 / (2 * 1.35))


def test_layers_as_stiff_as_the_rest_are_an_even_material():
    e1, e2, e3, v12, v13, v23, g12, g13, g23 = engineering_constants(layered(e_z=2000.0))
    assert e1 == e2 == e3 and v12 == v13 == v23 and g12 == g13 == g23


def test_the_deck_of_a_layered_material():
    text = deck(layered())
    # Eight to the first line and G23 alone on the next, as CalculiX reads them.
    assert after(text, "*ELASTIC, TYPE=ENGINEERING CONSTANTS") == [
        "2000, 2000, 1000, 0.35, 0.175, 0.175, 740.7407407, 370.3703704",
        "370.3703704",
    ]
    assert after(text, "*DENSITY") == ["1.27e-09"]
    # A card that is named before the section that uses it.
    assert text.index("*ORIENTATION") < text.index("*SOLID SECTION")


def test_the_deck_of_an_even_material_has_no_orientation():
    text = deck(EVEN)
    assert "ORIENTATION" not in text and "ENGINEERING" not in text
    assert after(text, "*ELASTIC") == ["210000, 0.3"]


def state(**of) -> list[float]:
    return [float(of.get(key, 0)) for key in ("xx", "yy", "zz", "xy", "yz", "zx")]


def test_the_three_utilisations_of_a_stress_state():
    found = utilisations(np.array([state(zz=10, zx=3, yz=4)]), layered())
    mises = np.sqrt(100 + 3 * 25)
    assert [(one.governs, one.limit_mpa, one.limit_is) for one in found] == [
        ("von Mises", 50.0, "yield"),
        ("pull between layers", 20.0, "tensile"),
        ("shear between layers", 15.0, "shear"),
    ]
    assert [one.stress[0] for one in found] == pytest.approx([mises, 10, 5])
    assert [one.stress[0] / one.limit_mpa for one in found] == pytest.approx([mises / 50, 0.5, 1 / 3])


def test_a_pull_across_layers_governs_over_a_greater_share_of_nothing_else():
    """A pull of 10 MPa across layers against 20 is 0.5; a von Mises of 10 against 50 is 0.2."""
    found = governing(np.zeros((1, 3)), np.array([state(zz=10)]), layered())
    assert (found.governs, found.stress_mpa, found.limit_mpa, found.limit_is) == ("pull between layers", pytest.approx(10), 20.0, "tensile")
    assert found.factor == pytest.approx(2)


def test_pressed_layers_are_not_pulled():
    pull = utilisations(np.array([state(zz=-30)]), layered())[1]
    assert pull.stress.tolist() == [0]
    assert governing(np.zeros((1, 3)), np.array([state(zz=-30)]), layered()).governs == "von Mises"


def test_the_shear_between_layers():
    found = governing(np.zeros((1, 3)), np.array([state(zx=9)]), layered())
    assert (found.governs, found.stress_mpa, found.limit_mpa) == ("shear between layers", pytest.approx(9), 15.0)
    # A shear within the layers is none between them.
    assert utilisations(np.array([state(xy=9)]), layered())[2].stress.tolist() == pytest.approx([0])


@pytest.mark.parametrize(
    ("down", "pull", "shear"),
    [
        ((0, 0, -1), 30, np.hypot(5, 6)),
        ((0, 0, 1), 30, np.hypot(5, 6)),
        ((-1, 0, 0), 10, np.hypot(4, 6)),
        ((0, 1, 0), 20, np.hypot(4, 5)),
        # Across the plane at 45 degrees between x and z: the pull is (xx + zz) / 2 + zx.
        ((-0.70710678118, 0, -0.70710678118), 26, np.sqrt(((10 + 6) ** 2 + (4 + 5) ** 2 + (6 + 30) ** 2) / 2 - 26**2)),
    ],
)
def test_the_pull_and_the_shear_on_the_layer_s_plane(down, pull, shear):
    stress = np.array([state(xx=10, yy=20, zz=30, xy=4, yz=5, zx=6)])
    found = utilisations(stress, layered(down))
    assert [found[1].stress[0], found[2].stress[0]] == pytest.approx([pull, shear])


def test_the_highest_share_of_all_nodes_governs_with_its_node():
    nodes = np.array([[0, 0, 0], [1, 0, 0], [2, 0, 0]], dtype=float)
    # Node 0 has the most von Mises, 40 of 50 (0.8). Node 2 is pulled apart, 18 of 20 (0.9).
    stress = np.array([state(xx=40), state(xx=5), state(zz=18)])
    found = governing(nodes, stress, layered())
    assert (found.governs, found.stress_mpa, found.at) == ("pull between layers", pytest.approx(18), [2.0, 0.0, 0.0])
    assert found.factor == pytest.approx(20 / 18)


def test_an_even_material_is_held_to_von_mises_alone():
    stress = np.array([state(zz=10)])
    assert [one.governs for one in utilisations(stress, EVEN)] == ["von Mises"]
    found = governing(np.zeros((1, 3)), stress, EVEN)
    assert (found.governs, found.limit_mpa, found.limit_is, found.factor) == ("von Mises", 235.0, "yield", pytest.approx(23.5))


def test_nothing_stressed_is_refused_in_layers_too():
    with pytest.raises(EngineError) as error:
        governing(np.zeros((1, 3)), np.array([state()]), layered())
    assert "nothing is stressed" in error.value.message


@pytest.mark.parametrize(("name", "down"), AXES.items())
def test_the_estimate_names_the_face_on_the_bed(name, down):
    assert estimate(layered(down)) == f"printed in layers, {name} on the bed; layer strengths are typical values for PETG, not of this printer"


def test_the_estimate_of_a_slanted_print_and_of_an_even_material():
    assert estimate(layered((0.6, 0.0, -0.8))).startswith("printed in layers, (0.6, 0, -0.8) on the bed;")
    assert estimate(EVEN) is None


LAYERS = {"e_z_mpa": 1087, "pull_z_mpa": 13.4, "shear_z_mpa": 7.7}


def printed(**changes):
    return {**a_job()["material"], "kind": "layered", "down": [0, 0, -1], "layers": LAYERS, **changes}


def test_a_layered_job_reads(write_job):
    material = read_job(write_job(a_job(material=printed(down=[0.5774, 0.5774, -0.5773])))).material
    assert np.linalg.norm(material.down) == pytest.approx(1, abs=1e-12)
    assert material.layers == Layers(e_z_mpa=1087.0, pull_z_mpa=13.4, shear_z_mpa=7.7)
    assert read_job(write_job(a_job())).material.layers is None


@pytest.mark.parametrize(
    ("changes", "words"),
    [
        ({"down": None}, "material.down must be three finite numbers, a unit vector"),
        ({"down": [0, 0, -2]}, "material.down must be three finite numbers, a unit vector"),
        ({"down": [0, 0, float("nan")]}, "material.down must be three finite numbers, a unit vector"),
        ({"down": "-z"}, "material.down must be three finite numbers, a unit vector"),
        ({"layers": None}, "material.layers must be an object"),
        ({"layers": {**LAYERS, "e_z_mpa": 0}}, "material.layers.e_z_mpa must be a number over 0"),
        ({"layers": {**LAYERS, "pull_z_mpa": "13"}}, "material.layers.pull_z_mpa must be a number over 0"),
        ({"layers": {"e_z_mpa": 1087, "pull_z_mpa": 13.4}}, "material.layers.shear_z_mpa must be a number over 0"),
        # Far stiffer across the layers than along them: with these Poisson's ratios no material is like that.
        ({"layers": {**LAYERS, "e_z_mpa": 5000}}, "no material has these stiffnesses"),
    ],
)
def test_what_a_layered_material_may_not_say(write_job, changes, words):
    with pytest.raises(EngineError) as error:
        read_job(write_job(a_job(material=printed(**changes))))
    assert error.value.code == "job"
    assert words in error.value.message
