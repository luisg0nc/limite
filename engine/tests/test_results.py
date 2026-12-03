import numpy as np
import pytest

from limite_kernel.events import EngineError
from limite_kernel.results import RAMP, colours, drawn_scale, extremes, von_mises


def test_von_mises():
    stress = np.array([[100, 0, 0, 0, 0, 0], [0, 0, 0, 50, 0, 0], [0, 0, 0, 0, 0, 50], [30, 30, 30, 0, 0, 0]], dtype=float)
    assert von_mises(stress) == pytest.approx([100, 86.6, 86.6, 0], abs=0.01)


def test_the_largest_values_and_where():
    nodes = np.array([[0, 0, 0], [1, 2, 3], [4, 5, 6]], dtype=float)
    stress, deflection = extremes(nodes, np.array([1.0, 9.0, 2.0]), np.array([0.1, 0.2, 0.5]))
    assert stress == (9.0, [1.0, 2.0, 3.0])
    assert deflection == (0.5, [4.0, 5.0, 6.0])


def test_the_factor_needs_a_stress():
    from limite_kernel.results import factor

    assert factor(50.0, 10.0) == 5.0
    with pytest.raises(EngineError) as error:
        factor(50.0, 0.0)
    assert "nothing is stressed" in error.value.message


def lightness(colour: str) -> float:
    """CIE L* of an sRGB colour."""
    parts = [int(colour[i : i + 2], 16) / 255 for i in (1, 3, 5)]
    r, g, b = [p / 12.92 if p <= 0.04045 else ((p + 0.055) / 1.055) ** 2.4 for p in parts]
    y = 0.2126 * r + 0.7152 * g + 0.0722 * b
    return 116 * y ** (1 / 3) - 16


def test_the_ramp_rises_in_lightness_from_dark_blue_to_light_yellow():
    assert len(RAMP) == 9
    assert [stop["at"] for stop in RAMP] == [i / 8 for i in range(9)]
    light = [lightness(stop["colour"]) for stop in RAMP]
    # Even steps enough that it reads by lightness alone.
    assert all(b - a > 5 for a, b in zip(light, light[1:]))
    low, high = RAMP[0]["colour"], RAMP[-1]["colour"]
    assert int(low[5:], 16) > int(low[1:3], 16)
    assert int(high[1:3], 16) > 200 and int(high[3:5], 16) > 200 and int(high[5:], 16) < 120


def test_colours_are_the_ramp_between_its_stops():
    def rgb(colour):
        return np.array([int(colour[i : i + 2], 16) / 255 for i in (1, 3, 5)])

    found = colours(np.array([0.0, 20.0, 80.0, 5.0, -1.0, 90.0]), 80.0)
    np.testing.assert_allclose(found[0], rgb(RAMP[0]["colour"]))
    np.testing.assert_allclose(found[1], rgb(RAMP[2]["colour"]))
    np.testing.assert_allclose(found[2], rgb(RAMP[8]["colour"]))
    # Half way between two stops, in sRGB.
    np.testing.assert_allclose(found[3], (rgb(RAMP[0]["colour"]) + rgb(RAMP[1]["colour"])) / 2)
    np.testing.assert_allclose(found[4], found[0])
    np.testing.assert_allclose(found[5], found[2])


def test_the_drawn_scale():
    # The largest displacement drawn as 5 % of the diagonal.
    assert drawn_scale(200.0, 0.1) == pytest.approx(100.0)
    # Never smaller than it is.
    assert drawn_scale(200.0, 50.0) == 1.0
    assert drawn_scale(200.0, 0.0) == 1.0
