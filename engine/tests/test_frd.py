import pytest

from limite_kernel.events import EngineError
from limite_kernel.frd import read_frd


def test_displacements_and_stresses_at_the_nodes(fixtures):
    # As CalculiX 2.24 wrote it for one tetrahedron. A negative number runs into the one before it.
    found = read_frd(fixtures / "one-tet.frd", 10)
    assert found.displacement.shape == (10, 3) and found.stress.shape == (10, 6)
    assert found.displacement[3] == pytest.approx([2.60082e-05, -2.97061e-05, -1.55803e-05])
    assert found.displacement[0] == pytest.approx([0, 0, 0])
    # xx, yy, zz, xy, yz, zx.
    assert found.stress[0] == pytest.approx([-0.134999, -0.134999, -0.314997, -3.25687e-08, -0.0298673, -0.0298673])
    assert found.stress[9] == pytest.approx([0.357811, 0.357811, 0.472504, 0.00597342, 0.0268806, -0.0119469])


def test_a_node_with_no_result(fixtures):
    with pytest.raises(EngineError) as error:
        read_frd(fixtures / "one-tet.frd", 11)
    assert (error.value.code, error.value.stage) == ("solve", "read")


@pytest.mark.parametrize("cut", ["DISP", "STRESS"])
def test_a_missing_block(tmp_path, fixtures, cut):
    text = (fixtures / "one-tet.frd").read_text().replace(f"-4  {cut}", "-4  OTHER")
    (tmp_path / "cut.frd").write_text(text)
    with pytest.raises(EngineError) as error:
        read_frd(tmp_path / "cut.frd", 10)
    assert cut in error.value.message


def test_a_value_that_is_no_number(tmp_path, fixtures):
    text = (fixtures / "one-tet.frd").read_text().replace(" 2.60082E-05", "         NaN")
    (tmp_path / "nan.frd").write_text(text)
    with pytest.raises(EngineError):
        read_frd(tmp_path / "nan.frd", 10)
