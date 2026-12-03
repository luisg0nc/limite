import numpy as np
import pytest

from limite_kernel.deck import deck_text, force_shares
from limite_kernel.job import Material
from limite_kernel.mesh import Mesh

STEEL = Material(name="steel", e_mpa=210000.0, poisson=0.3, density=7.85e-9, limit_mpa=235.0, limit_is="yield")


def after(text: str, keyword: str) -> list[str]:
    """The lines under a keyword line, up to the next one."""
    lines = text.splitlines()
    start = lines.index(keyword) + 1
    end = next((i for i in range(start, len(lines)) if lines[i].startswith("*")), len(lines))
    return lines[start:end]


def one_tet() -> Mesh:
    return Mesh(nodes=np.arange(30, dtype=float).reshape(10, 3), tets=np.arange(10).reshape(1, 10), surfaces={})


def test_the_node_order_of_one_element():
    text = deck_text(one_tet(), fixed=np.array([0, 4]), loads={}, material=STEEL)
    # gmsh's last two mid-side nodes, of the edges 2-3 and 1-3, swap for CalculiX's order.
    assert after(text, "*ELEMENT, TYPE=C3D10, ELSET=EALL") == ["1, 1, 2, 3, 4, 5, 6, 7, 8, 10, 9"]


def test_the_whole_deck():
    text = deck_text(one_tet(), fixed=np.array([0, 4]), loads={7: np.array([0.0, -2.5, 1.0])}, material=STEEL)
    assert after(text, "*NODE, NSET=NALL")[:2] == ["1, 0, 1, 2", "2, 3, 4, 5"]
    assert after(text, "*MATERIAL, NAME=PART") == []
    assert after(text, "*ELASTIC") == ["210000, 0.3"]
    assert after(text, "*DENSITY") == ["7.85e-09"]
    assert after(text, "*NSET, NSET=FIXED") == ["1, 5"]
    assert after(text, "*BOUNDARY") == ["FIXED, 1, 3"]
    assert after(text, "*CLOAD") == ["8, 2, -2.5", "8, 3, 1"]
    assert after(text, "*NODE FILE") == ["U"]
    assert after(text, "*EL FILE") == ["S"]
    assert "*SOLID SECTION, ELSET=EALL, MATERIAL=PART" in text
    assert "*STEP\n*STATIC\n" in text and text.endswith("*END STEP\n")


def two_triangles() -> tuple[np.ndarray, np.ndarray]:
    """A 10 mm square in two 6-node triangles of equal area: corners 0 to 3, mid-side nodes 4 to 8."""
    nodes = np.array(
        [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [5, 0, 0], [10, 5, 0], [5, 5, 0], [5, 10, 0], [0, 5, 0]], dtype=float
    )
    return nodes, np.array([[0, 1, 2, 4, 5, 6], [0, 2, 3, 6, 7, 8]])


def test_a_force_goes_to_the_mid_side_nodes_by_area():
    nodes, triangles = two_triangles()
    shares = force_shares(nodes, triangles, (0.0, 0.0, -100.0))
    assert sorted(shares) == [4, 5, 6, 7, 8]
    for triangle in triangles:
        assert sum(-100 / 2 / 3 for _ in triangle[3:]) == pytest.approx(-50)
    # Node 6, on the shared side, has a third of each triangle's 50 N.
    assert shares[6][2] == pytest.approx(-100 / 3)
    assert shares[4][2] == pytest.approx(-50 / 3)
    np.testing.assert_allclose(sum(shares.values()), [0, 0, -100])


def test_a_larger_triangle_takes_more():
    nodes, triangles = two_triangles()
    nodes[[3, 7, 8]] = [[0, 30, 0], [5, 20, 0], [0, 15, 0]]
    shares = force_shares(nodes, triangles, (60.0, 0.0, 0.0))
    # Areas 50 and 150: 15 N and 45 N.
    assert shares[4][0] == pytest.approx(5)
    assert shares[8][0] == pytest.approx(15)
    assert sum(share[0] for share in shares.values()) == pytest.approx(60)
