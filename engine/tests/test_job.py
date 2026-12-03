import pytest

from conftest import a_job
from limite_kernel.events import EngineError
from limite_kernel.job import read_job


def refused(write_job, job) -> EngineError:
    with pytest.raises(EngineError) as error:
        read_job(write_job(job))
    return error.value


def test_a_job_reads(write_job):
    job = read_job(write_job(a_job()))
    assert [one.name for one in job.fixed] == ["wall"]
    assert job.loads[0].force_n == (0.0, 0.0, -200.0)
    assert job.faces["cube/body/F6"].normal == (0.0, 0.0, 1.0)
    assert (job.size_mm, job.most_elements, job.threads, job.run_s) == (2.0, 200000, 2, 540.0)


@pytest.mark.parametrize(
    ("changes", "words"),
    [
        ({"fixed": []}, "nothing is held fixed"),
        ({"loads": []}, "nothing pushes on the part"),
        ({"loads": [{"name": "hook", "force_n": [0, 0, float("nan")], "faces": ["cube/body/F6"]}]}, "the load hook needs force_n as three finite numbers"),
        ({"loads": [{"name": "hook", "force_n": [0, 0, 0], "faces": ["cube/body/F6"]}]}, "the load hook has a force of 0 N"),
        ({"loads": [{"name": "hook", "force_n": [0, 0, -1], "faces": ["cube/body/F9"]}]}, "the load hook names cube/body/F9, which faces does not list"),
        ({"fixed": [{"name": "wall", "faces": []}]}, "the fixed set wall names no face"),
        ({"protocol": 2}, "the job is of protocol 2; this engine speaks 1"),
        ({"step": "part.step"}, "step must be the whole path of the part's STEP file"),
        ({"threads": 0}, "threads must be a whole number of at least 1"),
        ({"mesh": {"size_mm": 0, "most_elements": 5}}, "mesh.size_mm must be a number over 0"),
        ({"faces": {"cube/body/F5": {"type": "plane", "area": 100.0, "centre": [5, 5, 0]}}}, "the face cube/body/F5 is a plane and needs its normal"),
    ],
)
def test_what_a_job_may_not_say(write_job, changes, words):
    error = refused(write_job, a_job(**changes))
    assert (error.code, error.stage) == ("job", "mesh")
    assert words in error.message


def with_mesh(mesh) -> dict:
    faces = a_job()["faces"]
    faces["cube/body/F6"]["mesh"] = mesh
    return a_job(faces=faces)


def test_a_face_may_carry_its_mesh_as_torno_gives_it(write_job):
    told = {"positions": [0, 0, 10, 10, 0, 10, 10, 10, 10], "triangles": [0, 1, 2]}
    job = read_job(write_job(with_mesh(told)))
    assert job.faces["cube/body/F6"].mesh.positions.shape == (3, 3)
    assert job.faces["cube/body/F6"].mesh.triangles.tolist() == [[0, 1, 2]]
    assert job.faces["cube/body/F5"].mesh is None


@pytest.mark.parametrize(
    "mesh",
    [
        [],
        {"positions": [0, 0, 10, 10, 0], "triangles": [0, 1, 2]},
        {"positions": [0, 0, 10, 10, 0, 10, 10, 10, float("nan")], "triangles": [0, 1, 2]},
        {"positions": [0, 0, 10, 10, 0, 10, 10, 10, 10], "triangles": [0, 1, 3]},
        {"positions": [0, 0, 10, 10, 0, 10, 10, 10, 10], "triangles": [0, 1]},
        {"positions": [0, 0, 10, 10, 0, 10, 10, 10, 10], "triangles": [0, 1, 1.5]},
        {"positions": [0, 0, 10, 10, 0, 10, 10, 10, 10], "triangles": []},
        # No area: it has no centre.
        {"positions": [0, 0, 10, 1, 0, 10, 2, 0, 10], "triangles": [0, 1, 2]},
    ],
)
def test_a_face_mesh_that_is_not_one(write_job, mesh):
    assert "the mesh of cube/body/F6" in refused(write_job, with_mesh(mesh)).message


def test_a_material_of_no_stiffness(write_job):
    material = {**a_job()["material"], "poisson": 0.5}
    assert "material.poisson" in refused(write_job, a_job(material=material)).message


def test_a_file_that_is_no_json(tmp_path):
    (tmp_path / "job.json").write_text("{")
    with pytest.raises(EngineError) as error:
        read_job(tmp_path / "job.json")
    assert error.value.code == "job"
