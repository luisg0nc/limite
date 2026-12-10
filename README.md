<p align="center">
  <img src="icons/limite.svg" alt="The limite logo: a beam held at a wall and bent by a load" width="96" height="96">
</p>

<h1 align="center">limite</h1>

<p align="center">
  Strength checks of torno parts, run on your computer.<br>
  You say what holds the part and what pushes on it. The agent writes the study. CalculiX solves it.
</p>

<p align="center">
  <a href="https://github.com/luisg0nc/limite/actions/workflows/ci.yml"><img src="https://github.com/luisg0nc/limite/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue" alt="Apache-2.0 licence"></a>
</p>

<p align="center">
  A toolkit for <a href="https://github.com/luisg0nc/molda">MOLDA</a> ·
  <a href="https://molda.luisg.me/limite/">limite in the MOLDA manual</a>
</p>

<p align="center">
  <a href="#why-limite">Why</a> ·
  <a href="#features">Features</a> ·
  <a href="#getting-started">Getting started</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#contributing">Contributing</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/luisg0nc/limite/main/docs/images/hero-dark.png">
    <img src="https://raw.githubusercontent.com/luisg0nc/limite/main/docs/images/hero.png" alt="The study of a clamp arm in a MOLDA demo project: the arm coloured by stress, a yellow arrow for the load on its end and a see-through copy that shows how it bends" width="700">
  </picture>
</p>

> [!NOTE]
> limite is new as a toolkit for MOLDA, which runs on x86-64 Linux and on Apple silicon Macs. On a Mac, MOLDA is a
> preview: "built and smoke-tested by CI; a chat with Claude was not tried on a Mac". Expect rough edges, and please
> [open an issue](https://github.com/luisg0nc/limite/issues) when you find one.

## Why limite

limite is a toolkit for [MOLDA](https://molda.luisg.me), a desktop workbench where an AI coding agent builds
things. limite checks whether a part made with [torno](https://github.com/luisg0nc/torno) is strong enough. A study says
what holds the part, what pushes on it and the safety factor it needs.

A result is only about the loads, fixed faces and material you gave it. limite does not look at other loads, impact,
repeated loading, heat, creep or the screws that hold the part. For a printed part the result is an estimate.

## Features

- **Solved on your computer.** limite meshes the part with [gmsh](https://gmsh.info/) and solves it with
  [CalculiX](http://www.calculix.de/).
- **Seen on the part.** The part is coloured by stress and drawn as it bends, with markers at the largest stress and
  deflection.
- **A factor and what sets it.** The study holds when its factor, the limit divided by the stress that governs, is at
  least your safety factor.
- **Point at the faces.** Click a face, or pin a note to it, to show the agent what is held and what is loaded.
- **Kept up to date.** A study is built again after each good build of its part, and requirements on it run again too.
- **Change it yourself.** The Study panel changes a load, the safety factor, the mesh size or the print settings without
  asking the agent. Nothing is written until you press Apply.
- **Printed parts and metals.** There are numbers for PLA, PETG, ABS, ASA, PA12, PC, two aluminium alloys, two
  structural steels and two stainless steels. A printed part is solved with the way it lies on the bed, its walls and
  its infill.

## Getting started

### Requirements

- MOLDA, on x86-64 Linux or an Apple silicon Mac, with [Claude Code](https://code.claude.com/docs) installed and
  signed in. An Intel Mac cannot run it.
- The torno toolkit.
- CalculiX 2.20 or later, as `ccx` or `ccx_2.*` on your `PATH`. Install it yourself. On Debian, Ubuntu and Fedora the
  package is `calculix-ccx`. For a Mac, see [CalculiX on a Mac](#calculix-on-a-mac).
- [uv](https://docs.astral.sh/uv/), which makes the Python environment for limite's engine. The MOLDA package comes
  with uv. If you run MOLDA from source, install uv yourself. The engine needs Python 3.12 or later, which uv downloads
  if you have none.
- To be online for the first setup. It downloads gmsh among other things (its package is about 100 MB).
- On Linux, a few system libraries for gmsh, `libGLU.so.1` among them.

On Linux with an x86-64 processor you can skip CalculiX, uv and those libraries and [use a container](#or-a-container).

#### Or a container

MOLDA 1.2 or later can run limite's engine in a container, with Docker or Podman. In the Toolkits room, choose "In a
container" under limite and press "Get the image". The image is about 316 MB to download and takes about 920 MB on
disk. It holds CalculiX 2.21 (Ubuntu 24.04's package), the libraries gmsh needs and the engine's Python environment
with gmsh 4.15.2. It holds none of limite's code, which MOLDA runs from the toolkit's folder as it does natively. The
engine runs as you, with no network.

The container is optional, and limite still needs torno. There is no image for ARM, since gmsh has no package for Linux
on ARM, so a Mac with Apple silicon uses the [micromamba way](#calculix-on-a-mac).
[engine/image/SOURCES](engine/image/SOURCES) says where the source of each program in the image is, and the image's
`/licenses` folder holds the licences.

#### CalculiX on a Mac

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

### Install

The [MOLDA package](https://github.com/luisg0nc/molda/releases/latest) comes with limite. To add another version, open
the Toolkits room with no project open and press "Add a toolkit". Then give it a
[release's](https://github.com/luisg0nc/limite/releases) `limite-<version>.tgz`, either as a file or as its `https`
address. When MOLDA has two versions of limite, it runs the newer one that it can load.

A toolkit is trusted code. It runs with your rights and MOLDA doesn't sandbox it.

### First setup

Open the Toolkits room, make sure torno reads "Ready" and press "Make it now" under limite. If CalculiX is missing,
install it and press "Check again". On a Mac, quit MOLDA and open it again after the install. With a
[container](#or-a-container), press "Get the image" in place of all that. Then, in a project with a torno part that has
a good build, ask in the chat:

> Is the bracket strong enough to hold a 20 kg bag? It will be screwed to the wall by its back face, and the bag hangs
> on the end of the arm. I'll print it in PETG.

The [manual](https://molda.luisg.me/limite/) follows this study to its result, and says how far to trust one.

## How it works

A study is a folder of a MOLDA project with a `study.json`. The agent, Claude Code, writes it:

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

Saving the file starts the build. limite's engine, a Python package in `engine/`, meshes the part, writes the problem
for CalculiX, reads the answer and draws it. gmsh and CalculiX each run as a program of their own. A solve can take
minutes, and you can keep chatting.

## Contributing

Issues and pull requests are welcome. For anything bigger than a small fix, open an issue first.
[CONTRIBUTING.md](https://github.com/luisg0nc/limite/blob/main/CONTRIBUTING.md) says how to send a change. Report a
security problem in private, as [SECURITY.md](https://github.com/luisg0nc/limite/blob/main/SECURITY.md) says.

### Work on it

You need Node 22.12 or later and pnpm.

```sh
pnpm install
pnpm typecheck
pnpm test          # the unit tests, against a stand-in engine
pnpm run pack      # builds dist/ and writes limite-<version>.tgz
```

`pnpm install` takes `@molda/sdk` from the `sdk-v1.3.0` release of [MOLDA](https://github.com/luisg0nc/molda), at the
address `package.json` names. The `@molda` name on npm belongs to someone else, so never install `@molda/sdk` from
the npm registry.

Keep the `run` in `pnpm run pack`. `pnpm pack` is pnpm's own command and makes an npm package.

The engine is in `engine/`, described in [its README](engine/README.md). Its tests can run without gmsh or CalculiX:

```sh
cd engine
uv sync --frozen
uv run --no-sync pytest -m "not gmsh and not ccx"
```

Without `-m`, the tests marked `gmsh` and `ccx` run too, and each one skips itself if its program doesn't start or
isn't found.

No unit test runs a real solve. After a change to the engine, or to how the toolkit talks to it, run the check that
does. It needs `ccx` on your `PATH`. From the repository's root:

```sh
export UV_PROJECT_ENVIRONMENT="$PWD/engine/.venv"
uv sync --frozen --no-install-project --project engine
node test/real-solve.mjs
```

The engine's image is made from `engine/Containerfile`. Build it from the repository's root, and run the same check
in it:

```sh
docker build -f engine/Containerfile --build-arg LOCK_SHA256="$(sha256sum engine/uv.lock | cut -d' ' -f1)" -t limite-engine .
node test/real-solve.mjs --image limite-engine
```

CI builds the image, and pushes nothing, when the Containerfile or the lock changes. Only the "Engine image" workflow,
run by hand for a release, pushes it. It prints the digest and size that `container` in `toolkit.json` takes.
[docs/hand-checks.md](docs/hand-checks.md) lists what has been checked by hand and what has not.

To try a change in MOLDA, pack it and add the archive as a file. Give it a higher version in `toolkit.json` than the
one MOLDA has, or MOLDA won't switch to it. [Writing a toolkit](https://github.com/luisg0nc/molda/blob/main/docs/toolkits.md)
is the guide to the contract between a toolkit and MOLDA.

## Licence

Apache-2.0. See [LICENSE](LICENSE). gmsh and CalculiX have GPL licences. limite runs each as a separate program and
carries none of their code. The engine's image carries both, as programs of their own, with their licences and where
their source is.
