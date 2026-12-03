# limite

limite is a toolkit for [MOLDA](https://molda.luisg.me), a Linux desktop workbench where an AI coding agent builds
things. limite checks whether a part made with torno is strong enough. A study says what holds the part, what pushes on
it and the safety factor it needs. limite meshes the part with gmsh, solves it with CalculiX on your computer, colours
the part by stress and shows how it bends. A study is built again after each good build of its part.

## What it needs

- The torno toolkit.
- CalculiX 2.20 or later, as `ccx` or `ccx_2.*` on your `PATH`. Install it yourself. On Debian, Ubuntu and Fedora the
  package is `calculix-ccx`.
- [uv](https://docs.astral.sh/uv/), which makes the Python environment for limite's engine. The MOLDA package comes
  with uv. If you run MOLDA from source, install uv yourself. The first time, press "Make it now" in MOLDA's Toolkits
  room. That downloads gmsh among other things (its package is about 100 MB), so you need to be online. gmsh also needs
  a few system libraries, `libGLU.so.1` among them.

## Add it to MOLDA

The MOLDA package comes with limite. To add another version, open the Toolkits room with no project open and press
"Add a toolkit". Then give it a release's `limite-<version>.tgz`, either as a file or as its `https` address. When
MOLDA has two versions of limite, it runs the newer one that it can load.

A toolkit is trusted code. It runs with your rights and MOLDA doesn't sandbox it.

## Work on it

You need Node 22.12 or later and pnpm.

```sh
pnpm install
pnpm typecheck
pnpm test          # the unit tests, against a stand-in engine
pnpm run pack      # builds dist/ and writes limite-<version>.tgz
```

`pnpm install` takes `@molda/sdk` from the `sdk-v1.0.0` release of [MOLDA](https://github.com/luisg0nc/molda), at the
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

To try a change in MOLDA, pack it and add the archive as a file. Give it a higher version in `toolkit.json` than the
one MOLDA has, or MOLDA won't switch to it. [Writing a toolkit](https://github.com/luisg0nc/molda/blob/main/docs/toolkits.md)
is the guide to the contract between a toolkit and MOLDA.

## Licence

Apache-2.0. See [LICENSE](LICENSE). gmsh and CalculiX have GPL licences. limite runs each as a separate program and
carries none of their code.
