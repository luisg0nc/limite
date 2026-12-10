# limite's engine

It meshes a part with gmsh, solves it with CalculiX and draws the result. Apache-2.0. gmsh and CalculiX are GPL programs:
the engine runs each as a program in its own process, imports neither and carries none of their code.

- gmsh is the `gmsh` program of the PyPI wheel pinned in `pyproject.toml` (4.15.2), in the engine's environment. The
  wheel's script starts with whatever `python` is first on `PATH`, so the engine runs it with its environment's own
  interpreter. On Linux it needs a few system libraries, `libGLU.so.1` among them.
- CalculiX is not shipped with the engine. It takes `ccx` on `PATH`, else the newest `ccx_2.*` there, version 2.20 or
  later.
- `Containerfile` makes an image with CalculiX from Ubuntu's package and this engine's environment, for MOLDA's "In a
  container". It carries none of the engine's code, and `image/SOURCES` says where each program's source is.

Units: mm, N, MPa, tonne/mm³ for density. Z is up, in the part's own frame.

## The run protocol

One process for each op: `python -m limite_kernel <op> [args]`. Every line on stdout is one JSON object. The exit code is
0, or 1 for a solve that failed and for arguments that name no op (`usage`).

| Op | What it answers |
|---|---|
| `ping` | `{ "engine": "limite-kernel", "version": "0.1.0", "protocol": 1 }` |
| `versions` | `{ "gmsh": "4.15.2" \| null, "ccx": "2.xx" \| null, "problems": { "gmsh"?: string, "ccx"?: string } }`. Each program has 10 s to say its version. A problem is its own last line, or why it is not taken. |
| `materials` | the table of `src/limite_kernel/data/materials.json` |
| `solve --job <file> --out <dir>` | stage lines, then one end line |

A stage line is `{ "event": "stage", "stage": "mesh" | "deck" | "solve" | "read" | "draw", "line": string,
"fraction"?: number }`. The engine sends no `fraction` today. The end line is `{ "ok": true, "result": Result }` or
`{ "ok": false, "error": { "code": string, "message": string, "stage": string } }`.

| Code | When |
|---|---|
| `job` | `job.json` cannot be read or breaks a rule below |
| `mesh` | gmsh failed, made no tetrahedron, or the mesh is in pieces that do not touch (gmsh's last line and a next step), or the infill is 0 % and no element lies within the walls |
| `too_big` | more elements than the job allows, said before CalculiX starts, with the size that would fit |
| `face` | a referenced face is no surface of the mesh, or two |
| `solve` | CalculiX is missing or too old (said before meshing), reported an `*ERROR`, wrote results that cannot be read, or nothing is stressed |
| `timeout` | gmsh or CalculiX ran past its time |
| `engine` | a fault of the engine's own |

## The job

```json
{
  "protocol": 1,
  "step": "/abs/path/part.step",
  "faces": { "bracket/body/F7": { "type": "plane", "area": 120.0, "centre": [0, 0, 30], "normal": [0, 0, 1] } },
  "fixed": [{ "name": "wall", "faces": ["bracket/body/F3"] }],
  "loads": [{ "name": "hook", "force_n": [0, 0, -200], "faces": ["bracket/body/F7"] }],
  "material": { "name": "PETG", "kind": "even", "e_mpa": 2100, "poisson": 0.38, "density": 1.27e-9, "limit_mpa": 50, "limit_is": "yield" },
  "mesh": { "size_mm": 2.0, "most_elements": 200000 },
  "threads": 4,
  "run_s": 540
}
```

`faces` has every face that `fixed` and `loads` name (the example shows one). There is at least one fixed set and one
load. Each has a name, and each but gravity has a face. A plane has its outward `normal`.

A load is one of:

| Load | What it is |
|---|---|
| `{ "name", "force_n": [x, y, z], "faces" }` | a force in N, three finite numbers, not all zero, shared by its faces |
| `{ "name", "pressure_mpa": number, "faces" }` | a pressure in MPa on its faces, not 0. It pushes into the part; one under 0 pulls |
| `{ "name", "gravity": true }` | the part's own weight. It names no face, and a job has one at most |

With a load of gravity the job also says which way is down, as `"down_g": [x, y, z]`: a unit vector in the part's frame
(its length may be off by 0.001), the project's `-z` as the part stands.

A face may carry `mesh`, as torno's `face` gives it: `{ "positions": number[], "triangles": number[] }`, three numbers
a vertex and three vertex numbers a triangle, with some area. A face that is no plane should carry it: torno's `centre`
of such a face is a point on it, not the centre of its area.

A material is `"kind": "even"`, as above, or `"layered"` for a part printed in layers. A layered one has two more keys:

```json
"material": { "name": "PETG", "kind": "layered", "e_mpa": 2100, "poisson": 0.35, "density": 1.27e-9, "limit_mpa": 50, "limit_is": "yield",
  "down": [0, 0, -1], "layers": { "e_z_mpa": 1087, "pull_z_mpa": 13.4, "shear_z_mpa": 7.7 } }
```

`down` is the way to the bed, a unit vector in the part's frame (its length may be off by 0.001). The print grew along
`-down`. `layers` has the stiffness across the layers, the pull that parts two of them and the shear that slides one on
the next. Its other numbers are those within a layer. Stiffnesses that no material could have are refused (`job`):
`1 - ν - 2ν²(e_z / e)³` has to be over 0.

A layered material may also say how the part is filled. Without `print` it is solid all through.

```json
"print": { "walls_mm": 1.2, "top_bottom_mm": 0.8, "infill": { "percent": 20, "pattern": "gyroid" } }
```

All of it is needed. `walls_mm` is over 0, `top_bottom_mm` is 0 or more, `percent` is 0 to 100, and `pattern` is one of
those below.

## Infill

A part with `print` is a solid skin around a core that is even and weaker. An element is skin when its centre (the mean
of its corners) is nearer than `top_bottom_mm` to a top or bottom surface, or nearer than `walls_mm` to any other. A
top or bottom surface is one turned 45° or less from flat on the bed, facing it or away. The other elements are core.

The core's stiffness (E and `e_z_mpa`, and with them the shear moduli) and its three strengths are the solid's times
`percent / 100` times the pattern's factor (`PATTERN_FACTOR` in `infill.py`). Its density is the solid's times
`percent / 100`, and its Poisson's ratio is the solid's. The skin and the core are two element sets with a material
each.

| Pattern | Factor |
|---|---|
| `gyroid`, `cubic` | 1.0 |
| `honeycomb` | 0.95 |
| `grid`, `triangles` | 0.9 |
| `lines`, `concentric`, `other` | 0.6 |

CalculiX cannot solve an element with no stiffness, so a core never has less than 1/10 000 of the solid's stiffness and
weight. At 0 % the core is held to no limit.

The skin is as fine as the mesh. On a 10 mm square beam with `walls_mm` 1.2 and `top_bottom_mm` 0.8, a 1 mm and a 2 mm
mesh put 0.38 and 0.36 of the volume in the skin, where the geometry has 0.38. A 4 mm mesh puts 0.22 there, so with
elements much larger than the walls the part comes out weaker than it will print. It can also err the other way: with
2 mm walls all round, the 2 mm mesh puts 0.74 in the skin where the geometry has 0.65.

## What a solve does

1. `mesh`: a `.geo` merges a copy of the STEP, in mm, with a physical surface for each surface and a physical volume of
   all, second order, `Mesh.MeshSizeMax` the job's size. gmsh writes `.msh` 4.1 in ASCII, with `-nopopup`, within 180 s.
   gmsh exits 0 over a STEP it cannot read and over a part that is no solid, so what it wrote is what tells.
2. Matching the faces. Each referenced face is the one surface whose area is within 1 % (at least 0.01 mm²) and whose
   centre of area is within 0.05 mm or 0.1 % of the part's box diagonal, whichever is larger. A plane's centre of area
   is the job's `centre`, and its normal has to be within 2° too. Any other face's centre of area is worked out from its
   `mesh`. When that finds no surface or several, or there is no `mesh`, the job's `centre`, a point on the face, picks
   the surface it lies on, within the same distance. None, or two, fails the solve. Nothing is chosen by being
   nearest.
3. `deck`: `C3D10` from gmsh's 10-node tetrahedra, with the last two nodes swapped for CalculiX's order. Fixed faces
   hold x, y and z. A force is spread over its faces by area; each 6-node triangle gives a third of its share to each
   mid-side node and none to the corners. A pressure is spread the same way: each triangle's share is the pressure
   times its area, along its normal into the part. Gravity is `*DLOAD` `GRAV` on every element, 9810 mm/s² along
   `down_g`. A layered material is transversely isotropic
   (`*ELASTIC, TYPE=ENGINEERING CONSTANTS`), turned by an `*ORIENTATION` whose local z is `-down`. Within a layer E and
   ν are the material's, and G is `E / 2(1 + ν)`. Across the layers E is `e_z_mpa`, and ν13, ν23, G13 and G23 are the
   layer's ν and G times `e_z / e`. No datasheet read gives those four, so they are a choice: layers as stiff as the
   rest make an even material.
4. `solve`: `ccx` with `OMP_NUM_THREADS` the job's `threads`, with what is left of `run_s`.
5. `read` and `draw`: the `.frd`'s `DISP` and `STRESS` at the nodes, and von Mises at each. CalculiX writes them in
   the part's frame, whatever the orientation.

gmsh and `ccx` run at `nice` 10, in the engine's own process group, so whoever ends that group ends them too. One past
its time is ended with all it started.

## What a result is held to

At each node, a stress over its limit. An even material has the first row alone.

| `governs` | The stress | `limit.mpa` | `limit.is` |
|---|---|---|---|
| `von Mises` | von Mises | `limit_mpa` | the material's `limit_is` |
| `pull between layers` | the stress along `-down`, on the layers' plane, when it pulls (pressed layers count as 0) | `layers.pull_z_mpa` | `tensile` |
| `shear between layers` | the shear on the layers' plane | `layers.shear_z_mpa` | `shear` |

The highest share of a limit, over all nodes and rows, governs. `stress` is that row's stress at its worst node,
`limit` its limit, and `factor` the limit over the stress. At an equal share von Mises is named. `estimate` is then
`printed in layers, <down> on the bed; layer strengths are typical values for <material>, not of this printer`, with
`<down>` one of `+x -x +y -y +z -z`, or the three numbers. With `print` it ends in
`; infill <percent>% <pattern> taken as an even, weaker core`. The drawing and `probe.bin` are of von Mises whatever
governs, and the ramp ends at the largest von Mises, `mises_max_mpa`, which in a printed part need not be
`stress.max_mpa`.

With infill, a node whose elements are all core is held to the core's limits, and `limit.mpa` is then the core's. A
node that any skin element has is held to the solid's. CalculiX gives a node one stress, the average over its elements,
so where skin meets core that average is between a stiff material's stress and a soft one's. The core's strength is
down by the same share as its stiffness, so at the same strain it is no nearer its limit than the skin. Held to the
core's limit, the average would be far over it: on a beam pulled along its length with a 20 % core, such a node reads
1.6 times the core's limit while the skin and the core are both near 0.26 of theirs.

## What `--out` holds after a solve

The engine writes nowhere else.

| File | What it is |
|---|---|
| `result.json` | the `result` of the end line |
| `study.glb` | mm, Z up. Two nodes, both the mesh's outer triangles with vertex colours from the ramp, 0 to the largest von Mises: `stress` (opaque) and `bent` (alpha 0.4, moved by the displacement times `drawn_scale`). The materials are unlit, so a shade is never read as a value. |
| `study.refs.json` | the ref map: the nodes `stress` and `bent` |
| `probe.bin` | little-endian float32, five a surface node: x, y, z, von Mises (MPa), the displacement's length (mm) |
| `run.log` | the last 200 lines of gmsh's and CalculiX's output |

A solve that fails leaves `run.log` (none when it failed before meshing). The deck, the mesh and CalculiX's files are
deleted either way.

## The result

```ts
interface Result {
  protocol: 1
  mesh: { nodes: number; elements: number; size_mm: number; seconds: number }
  solve: { seconds: number; threads: number }
  stress: { max_mpa: number; at: Vec3 }
  /** The largest von Mises, where the ramp of the drawing ends. */
  mises_max_mpa: number
  deflection: { max_mm: number; at: Vec3 }
  /** The limit the governing stress is held to, before the safety factor. */
  limit: { mpa: number; is: string }
  /** limit / governing stress. */
  factor: number
  governs: 'von Mises' | 'pull between layers' | 'shear between layers'
  /** null for an even material; the words of why it is an estimate otherwise. */
  estimate: string | null
  /** Makes the largest displacement 5 % of the part's box diagonal, and is at least 1. */
  drawn_scale: number
  ramp: Array<{ at: number; colour: string }>
  faces: Record<string, { surface: number }>
}
```

The ramp is `RAMP` in `results.py`: nine stops from dark blue to light yellow that rise evenly in lightness, so it
reads without telling red from green. The largest von Mises of a linear solve at a sharp corner, or at the edge of a
held face, grows as the mesh gets finer: read it with where it is.

## The materials

`data/materials.json` is read by the engine and by limite's main:

```
{ "format": 1, "materials": [{ "name", "aliases", "kind": "plastic" | "metal", "e_mpa", "poisson", "density",
  "limit_mpa", "limit_is": "yield" | "tensile", "layers"?, "source" }] }
```

`source` says where each number is from. A name matches with case, spaces and hyphens ignored, or by an alias. There is
no nearest material. The plastics' own numbers are of moulded resin, not of a print.

The six plastics also have `layers`. `e_z_mpa` and `pull_z_mpa` are a filament maker's numbers for specimens printed
solid and pulled across their layers (Polymaker's sheets, and Stratasys's for PA12). None of those sheets gives a shear
between layers, so `shear_z_mpa` is assumed: `pull_z_mpa / √3`, rounded down to 0.1. Of all this, a result's
`estimate` says only that the layer strengths are typical values.

## Tests

From this folder, with `UV_CACHE_DIR` under the system's temporary folder and `UV_PROJECT_ENVIRONMENT` set to `.venv`
here:

```sh
uv sync --frozen
uv run --no-sync pytest -m "not gmsh and not ccx"   # needs neither program
uv run --no-sync pytest                             # a marked test skips itself where its program is missing
```

`node toolkits/limite/test/real-solve.mjs`, run by hand from the repository root, solves a cantilever through limite's
`engine.ts` on the real engine.

The fixtures in `tests/fixtures/` were made once: `cube.step`, `sheet.step` and `cube.msh` by gmsh 4.15.2, `one-tet.frd`
by CalculiX 2.24.
