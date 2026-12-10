# Checks done by hand

No test runs a real container, so these are done by hand. Do them again when `engine/Containerfile`, `engine/uv.lock`
or `engine/image/` changes, and before a release.

## 1. The cantilever in the image

Build the image and run the real script in it, with the engine's environment made:

```sh
docker build -f engine/Containerfile --build-arg LOCK_SHA256="$(sha256sum engine/uv.lock | cut -d' ' -f1)" -t limite-engine .
node test/real-solve.mjs --image limite-engine
```

It exits 0 when a solve in the container meets the same limits as a native one: deflection within 5% of beam theory,
mid-span stress within 10%, and every file it wrote owned by you.

## 2. In MOLDA

With a MOLDA that has "In a container" and an image it can pull:

1. In the Toolkits room, choose "In a container" under limite and press "Get the image". limite reads "Ready", and its
   lines name gmsh and CalculiX as found.
2. Open a project with a torno part and build a study of it. The build's record says `container:` and the start of the
   image's digest.
3. While it solves, `docker ps` shows one container named `molda-limite-...`. `docker inspect` on it shows your own user,
   no network, the project read-only and `.molda/limite` writable.
4. Cancel a solve, close the project during one and quit during one. Each time `docker ps -a` shows no container of
   limite's, and no build is recorded.
5. Start MOLDA with no project and open one at once. limite still reads "Ready".

## What has been checked

On 2026-12-10, on Linux x86-64 with a rootful Docker, with the image built here and pulled from a registry on the same
computer:

- Check 1. The image's CalculiX 2.21 and a native 2.24 both gave 0.1910 mm of deflection and 29.97 MPa at mid-span, on
  the same 6446 elements.
- Check 2, all five steps, with a stand-in for torno's engine that exports a cube made by gmsh. MOLDA was built from
  the branch that adds containers, before its release.

Not checked:

- Podman, rootless Docker and SELinux.
- A pull of the image from ghcr.io, where it has not been published.
- The CI step and the image workflow on GitHub.
- Windows and macOS. There is no image for ARM.
