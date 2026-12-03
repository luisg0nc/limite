import math

import pytest

from limite_kernel.materials import find, table

NAMES = ["PLA", "PETG", "ABS", "ASA", "PA12", "PC", "aluminium 6061-T6", "aluminium 6082-T6", "steel S235", "steel S355", "stainless 304", "stainless 316"]
PLASTICS = NAMES[:6]
NUMBERS = ("e_mpa", "poisson", "density", "limit_mpa")
LAYER_NUMBERS = ("e_z_mpa", "pull_z_mpa", "shear_z_mpa")


@pytest.mark.parametrize("name", NAMES)
def test_the_six_plastics_and_no_metal_have_layer_numbers(name):
    material = find(name)
    assert ("layers" in material) == (name in PLASTICS)
    if name not in PLASTICS:
        return
    layers = material["layers"]
    assert set(layers) == set(LAYER_NUMBERS)
    assert all(math.isfinite(layers[key]) and layers[key] > 0 for key in LAYER_NUMBERS)
    # Across the layers a print is no stiffer and no stronger than the resin.
    assert layers["e_z_mpa"] <= material["e_mpa"] and layers["pull_z_mpa"] <= material["limit_mpa"]
    # No sheet read gives a shear between layers: it is assumed from the pull, and the source says so.
    assert layers["shear_z_mpa"] == math.floor(layers["pull_z_mpa"] / math.sqrt(3) * 10) / 10
    source = material["source"]
    after = source[source.index("Across the layers") :]
    for word in ("printed", "E ", "tensile strength", "Shear between layers assumed", "not measured", "https://"):
        assert word in after, word


def test_the_table_s_layers_make_a_material(write_job):
    from conftest import a_job
    from limite_kernel.job import read_job

    for name in PLASTICS:
        one = find(name)
        material = {key: one[key] for key in ("name", "e_mpa", "poisson", "density", "limit_mpa", "limit_is", "layers")}
        read_job(write_job(a_job(material={**material, "kind": "layered", "down": [0, 0, -1]})))



def test_the_table():
    told = table()
    assert told["format"] == 1
    assert [one["name"] for one in told["materials"]] == NAMES


@pytest.mark.parametrize("name", NAMES)
def test_every_number_has_a_source(name):
    material = find(name)
    assert set(material) <= {"name", "aliases", "kind", "e_mpa", "poisson", "density", "limit_mpa", "limit_is", "layers", "source"}
    assert material["kind"] in ("plastic", "metal")
    assert material["limit_is"] in ("yield", "tensile")
    assert all(math.isfinite(material[key]) and material[key] > 0 for key in NUMBERS)
    # A source a person can find says where each number is from, by the number's name.
    assert "https://" in material["source"]
    for word in ("E ", "Poisson", "density", material["limit_is"]):
        assert word in material["source"], word


@pytest.mark.parametrize("name", NAMES)
def test_the_numbers_are_in_the_units_the_deck_uses(name):
    material = find(name)
    assert 500 <= material["e_mpa"] <= 250_000
    assert 0.2 < material["poisson"] < 0.5
    # tonne/mm³
    assert 0.9e-9 <= material["density"] <= 8.5e-9
    assert 10 <= material["limit_mpa"] <= 600


@pytest.mark.parametrize("name", ["pet-g", "Petg", "PET G", "PETG", "PET-G"])
def test_a_name_without_case_spaces_or_hyphens(name):
    assert find(name)["name"] == "PETG"


def test_an_alias_and_a_name_that_is_not_known():
    assert find("Aluminium 6061 T6")["name"] == "aluminium 6061-T6"
    assert find("1.4301")["name"] == "stainless 304"
    assert find("PETG-CF") is None
    assert find("") is None


def test_no_two_materials_answer_to_one_name():
    from limite_kernel.materials import plain

    # One material's own names may come to the same, as PETG and PET-G do.
    names = [name for one in table()["materials"] for name in {plain(each) for each in [one["name"], *one["aliases"]]}]
    assert len(names) == len(set(names))
