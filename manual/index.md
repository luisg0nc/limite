# limite

limite checks whether a part made with torno is strong enough. You say what holds the part still, what pushes on it
and how much margin you want. limite meshes the part with [gmsh](https://gmsh.info/), solves it with
[CalculiX](http://www.calculix.de/) on your computer, and shows the part coloured by stress and drawn as it bends.

It adds one kind of item, the study. A study checks one torno part. It stands where that part stands, and it is built
again after each good build of the part.

A result is only about the loads, fixed faces and material you gave it. limite does not look at other loads, impact,
repeated loading, heat, creep or the screws that hold the part.

## What it needs

- MOLDA on x86-64 Linux or an Apple silicon Mac. An Intel Mac cannot run it. On a Mac, MOLDA is a preview: "built and
  smoke-tested by CI; a chat with Claude was not tried on a Mac".
- torno, switched on in the project. limite depends on it, since a study is of a torno part.
- uv, which runs limite's engine. The MOLDA package comes with it. If you run MOLDA from source, install it from
  [docs.astral.sh/uv](https://docs.astral.sh/uv/).
- Python 3.12 or later, which uv fetches if you have none. The first setup also fetches gmsh, about 100 MB, so it
  needs the network.
- CalculiX, version 2.20 or later. You install it, because limite doesn't ship it. On Debian, Ubuntu and Fedora the
  package is `calculix-ccx`. For a Mac, see below. limite uses `ccx` on `PATH`, or else the newest `ccx_2.*` there.

On Linux with an x86-64 processor you can instead run the engine in a container, with Docker or Podman, and install
neither CalculiX nor uv: see "Running the engine in a container".

gmsh comes with the engine's environment. On Linux it also needs a few system libraries, `libGLU.so.1` among them. If
one is missing, the gmsh check names it. Install it with your package manager. gmsh and CalculiX are GPL programs.
limite runs each as a program of its own and carries none of their code.

### CalculiX on a Mac

Homebrew has no formula for CalculiX, so on a Mac it comes from conda-forge, by way of micromamba. With
[Homebrew](https://brew.sh) installed, run these in a terminal:

```sh
brew install micromamba
micromamba create --yes --prefix "$HOME/.local/share/calculix" --channel conda-forge calculix=2.24
mkdir -p ~/.local/bin
ln -s "$HOME/.local/share/calculix/bin/ccx" ~/.local/bin/ccx
~/.local/bin/ccx -v
```

The last command prints "This is Version 2.24". CalculiX gets an environment of its own, and the link is all limite
needs: it finds `ccx` with no environment activated. If MOLDA was open meanwhile, quit it and open it again.

## First setup

1. Open the Toolkits room. Make sure torno reads "Ready".
2. On limite, press "Make it now".
3. Check the gmsh and CalculiX lines. If CalculiX is missing, install it and press "Check again". On a Mac, quit MOLDA
   and open it again after the install.

With a container, in place of steps 2 and 3: choose "In a container" under limite and press "Get the image".

## Running the engine in a container

MOLDA 1.2 or later can run limite's engine in a container, from an image made for limite. This is optional, and works
on x86-64 Linux only. There is no image for ARM, since gmsh has no package for Linux on ARM.

1. In the Toolkits room, under limite, choose "In a container". The line under it names Docker or Podman and the size.
2. Press "Get the image, about 316 MB". The image takes about 920 MB on disk.
3. When limite reads "Ready", build studies as usual.

The image holds CalculiX 2.21 from Ubuntu 24.04, the libraries gmsh needs and the engine's Python environment with gmsh
4.15.2. It holds none of limite's code, which MOLDA runs from the toolkit's folder. The engine runs as you, with no
network. It reads the project and the toolkit's folder, and writes only to limite's own folder in the project and to
its cache. Where torno's engine runs is torno's own setting.

A new version of limite may need another image. The Toolkits room then says the image is not here yet, or out of date,
and no solve runs until you press "Get the image" again. `engine/image/SOURCES` in limite's repository says where the
source of each program in the image is, and the image's `/licenses` folder holds their licences.

## A worked study: a bracket that holds a bag

You need a torno part with a good build. This example assumes a wall bracket called `bracket`, with a back plate that
screws to the wall and an arm that takes a bag of up to 20 kg. Ask Claude to make the bracket first, in torno.

1. Ask in the chat:

   > Is the bracket strong enough to hold a 20 kg bag? It will be screwed to the wall by its back face, and the bag
   > hangs on the end of the arm. I'll print it in PETG.

2. If you haven't said how it's made, Claude settles that first. limite takes the material from the part's
   `making.json`. A printed part also needs the face that goes on the bed, the walls, the top and bottom thickness and
   the infill. With one of these missing, the study's build fails and says so.
3. Claude makes the study. In the "Ask before edits" mode, MOLDA shows you a card first. Say it is called
   `bracket-load`. Claude doesn't make a study you haven't asked for or agreed to. It only suggests one.
4. Claude finds the faces. The best way to show it which are which is to click a face, or pin a note to it, before you
   send your message. Claude selects the faces it chose so you can check them.
5. Claude writes `bracket-load/study.json`:

   ```json
   {
     "format": 1,
     "part": "bracket",
     "of_build": 12,
     "fixed": [{ "name": "wall", "faces": ["bracket/body/F3"] }],
     "loads": [{ "name": "bag", "force_n": [0, 0, -196], "faces": ["bracket/body/F7"] }],
     "safety": 2
   }
   ```

   The face numbers and the build number are examples. Yours come from your part.

   - `fixed` is what is held still, and `loads` is what pushes. There can be up to 16 of each.
   - A load is a force in newtons (`[x, y, z]` in the part's own frame), a pressure (`pressure_mpa`, which pushes into
     the part when it is above 0) or the part's own weight (`"gravity": true`).
   - A face is a number of one build (`bracket/body/F7`) or a tag the part's model gave it (`bracket/body/@back`). A
     tag keeps its face through every rebuild, so Claude asks the part's model to tag a face before it loads it.
   - A mass in kilograms times 9.81 gives newtons, so 20 kg is 196 N.
   - `safety` is the margin you want, from 1 to 10. Unless you say otherwise, Claude uses 2 for a printed part and 1.5
     for metal.
   - `of_build` is the part build the face numbers were read from. A build numbers faces anew.

6. Saving the file starts the build. A solve can take minutes, and you can keep chatting. The status line shows that
   it's running and has "Cancel".
7. Open the study. The part is coloured by von Mises stress, with a legend, and a see-through copy shows how it bends.
   A small bend is drawn larger than it is, so you can see it. The held faces and the loads are drawn on it, with a marker
   at the largest stress and at the largest deflection. Move the pointer over the part to read the value there.
8. Read the Result panel. The study holds when the factor, which is the limit divided by the stress that governs, is at
   least your safety factor.

To keep checking as the part changes, ask Claude to add a requirement to the study: that it holds, that the stress
stays under a value, or that it bends less than a value. These run again whenever the part and the study are rebuilt.
While the part has a build the study hasn't solved, they read "Not checked".

## The Result panel

| Row | What it says |
| --- | --- |
| Factor | The limit over the governing stress. |
| Governs | What sets the factor: von Mises, or for a printed part the pull or the shear between layers. |
| Limit | The strength the stress is held to, and of which material. |
| Largest stress, Largest deflection | The values and where they are, in millimetres. |
| On the bed, Part | Which way a printed part was solved, and which build of the part. |
| Mesh, Times | The mesh's size and how long meshing and solving took. |

"Stress" and "Bent" turn each drawing on and off. The panel says when the result is of an older build of the part. If
you turn the part after solving a study with gravity, it offers "Build again", because gravity follows the way the part
stands. A part that isn't placed in the project is solved with gravity along its own -z, with a warning.

## Changing a study yourself

The Study panel shows the values of `study.json` that you can change without asking Claude:

- each load's size, in N for a force or MPa for a pressure, and which way a force pushes;
- the safety factor;
- the mesh size, in mm;
- the print settings the study already gives: the face on the bed, the walls, the top and bottom and the infill.

The part, and the faces that hold it and take the loads, stay as the file has them. The panel shows them as facts.

Nothing changes until you press "Apply". The line above it says what will change, such as "bag 196 to 250 N; mesh 2 to
1 mm". For a new mesh size it also says about how many elements the mesh will have, worked out from the last solve.
"Reset" puts every value back as the file has it, and Enter in a field never applies. If a value is out of range, the
field says why, in the words a failed build would use, and "Apply" stays off.

"Apply" has MOLDA write `study.json` for you. Only the values you changed are written, and the rest of the file stays as
it was. The study then builds again, and Claude's next prompt says that you changed the file.

MOLDA refuses the change, and the panel says why, while Claude is working, while the study is solving (cancel the build
first, or wait for it), or when the file has changed since the panel read it. The panel then shows the file as it is now
and keeps your other changes. If Claude or an editor changes the file while you are in the panel, the values follow it.

This needs MOLDA 1.3 or later. On an older MOLDA the panel only shows the values.

## When a study fails

A failed build says what to try. The last good result stays on screen, marked stale.

If you change the part and a face has no match any more, the build fails and names the load or fixed set that was on it.
Claude reads the part's new build and names the face again. A face named by a tag is never lost this way, unless the
model stops naming the tag. When it changes `of_build`, it rewrites every face number,
since an old number may point at a different face.

If the mesh needs too many elements, the build says so before solving and gives a size that fits. The size is
`mesh_mm`, from 0.2 to 50 mm, and 2 mm if you leave it out. You can change it in the Study panel.

## Materials

limite has numbers for PLA, PETG, ABS, ASA, PA12, PC, aluminium 6061-T6 and 6082-T6, steel S235 and S355, and
stainless 304 and 316. It never picks a material because it is close: PETG-CF is not PETG. For a part that isn't
printed, you can give your own numbers in `study.json`, with where they come from. A printed part has to be one of the
listed plastics, because only they have numbers across the layers.

## How far to trust a result

A printed part's result is an estimate, and the panel says why. The strength across the layers uses typical values
from filament makers' sheets, not tests of your printer. The shear strength between layers is not on those sheets, so
limite assumes it. Infill is treated as an even, weaker core inside a solid skin. With a mesh much coarser than the
walls, the part comes out weaker than it will print, and in other cases the skin can come out thicker than it is.

In a linear solve like this one, the largest stress at a sharp corner or at the edge of a held face keeps growing as
the mesh gets finer. Look at where the largest stress is before you act on its value.

To compare two ways of printing a part, make two studies with the same faces and loads and a different `down` in each.
Claude can set them side by side.

## What Claude gets

| Tool | What it does |
| --- | --- |
| `limite_result` | The newest good result: factor, what governs, largest stress and deflection, and whether the part has changed since. |
| `limite_studies` | Lists the studies, or one part's, side by side. |
| `limite_materials` | The materials with numbers, and where each one's numbers come from. |
| `limite_rebuild` | Solves a study again, for example after the part was turned. |

Claude shouldn't say a part passes without giving the factor, and it says when a result is an estimate.
