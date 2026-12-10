---
name: limite
description: How to check with limite whether a torno part is strong enough, as a study of the part that is meshed and solved. Use when a part holds or carries a load (a bracket, a hook, a clip, a shelf arm), when the person asks whether a part is strong enough or how much it bends, when a study fails or loses a face, and before saying anything about a part's strength.
---

# Strength checks with limite

A study is an item that checks one torno part: what holds the part still, what pushes on it, and the safety factor it
needs. Its build meshes the part with gmsh and solves it with CalculiX on this computer. The study stands where its
part stands, and is built again after each good build of the part.

## When to suggest one

When a part has to hold or carry a load, such as a bracket, a hook, a clip or a shelf arm, say that limite can check it
and what you would need to know. The person decides. Don't make a study they haven't asked for or agreed to.

## Making one

Call `mcp__molda__item_new` with `toolkit` `limite`, `kind` `study`, an `id` and `input` `{ "part": "bracket" }`. The
person may be asked first. The new item's folder has `study.json` with the part's newest good build in `of_build`, and
nothing yet in `fixed` and `loads`, so its first build fails until you fill them in. Fill in that file. It is the only
file of a study, and you write it.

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

| Key | What it takes |
| --- | --- |
| `part` | the torno part's id |
| `of_build` | the build of the part that all the face refs were read from |
| `body` | which part of the torno item, when it draws more than one; the face refs name it too |
| `fixed` | 1 to 16 of `{ "name", "faces" }`: what is held still |
| `loads` | 1 to 16, each with a `name` and one of `force_n` (N, with `faces`), `pressure_mpa` (MPa, into the part when over 0, with `faces`) or `"gravity": true` (the part's own weight) |
| `safety` | 1 to 10 |
| `mesh_mm` | the mesh's element size, 0.2 to 50 mm; 2 when left out |
| `making` | for a printed part, in this study alone: `down`, `walls_mm`, `top_bottom_mm`, `infill`, as in `making.json` |
| `material` | the person's own numbers, for a part that isn't printed (see "Materials") |
| `note` | text |

Each fixed set and load has a name of its own, 1 to 40 characters.

## Faces

A face is a ref such as `bracket/body/F7`, or a tag such as `bracket/body/@back`. A build numbers its faces anew, so
a number is of one build: read it from that build and put the build's number in `of_build`. `mcp__molda__builds` gives
the number.

Before you load or fix a face, tag it in the part's model (`tags(p, parts)`, in skill `torno-model`) and name the tag,
`bracket/body/@back`, in `study.json`. A tag keeps its face through every rebuild, where a number can be lost by an edit
that moves the face and fail the study. Build the part, check with `mcp__molda__describe` that the tag names the face
you mean, then write it. Use a number only for a face you cannot tag, such as a part of an imported model.

Take a face from the person where you can: what they selected, which each prompt names, or a pin. Otherwise start with
`mcp__molda__torno_faces`. One call lists the part's faces with the way each one goes, its area and its centre, and
filters them by direction and least area. Then use `mcp__molda__describe` for one ref, `mcp__molda__look` to frame it
and `mcp__molda__torno_measure` for a size the list doesn't give. Check that each face is the one you mean, and select
the faces with `mcp__molda__select` so the person sees them. Never pick a face by its number alone.

## Loads and safety

A force is `[x, y, z]` in newtons, in the part's frame as it is drawn, and all the faces of one load share it. Say
where the number comes from. A mass of `m` kg weighs `m × 9.81` N, so a 20 kg bag is 196 N, along whichever axis
points down for the part as it will be mounted. When you don't know the load, which way it pushes or what holds the
part, ask.

Unless the person says otherwise, use a safety factor of 2 for a printed part and 1.5 for metal.

## Materials

The material is the one torno's `making.json` names for the part. `mcp__molda__limite_materials` lists the ones limite
has numbers for, and with `name` it gives where one material's numbers come from.

For a material limite doesn't know, there are two ways on:

- Ask the person, with a question of the brief on the part: `mcp__molda__entry_add` with `kind` `question`, a `text`
  that starts with the part's id and a colon, and 2 to 6 `options`.
- Use the person's own numbers, in `study.json`'s `material`: `name`, `e_mpa`, `poisson`, `density` in tonne/mm³,
  `limit_mpa`, `limit_is` (`yield` or `tensile`) and `source`, which says where they come from.

The person's own numbers don't work for a printed part. It is solved by its layers, only the materials limite lists
have numbers across them, and a study of a printed part with a `material` fails. Ask the person which material it is,
and leave `material` out of `study.json`.

A printed part's making also has to say all of `down`, `walls_mm`, `top_bottom_mm` and `infill`, under `print` in
`making.json` or in the study's `making`. With one of them missing the build fails. Settle it in `making.json`, and ask
the person if you can't tell.

Never guess a number, and never pick a material because it is close. PETG-CF is not PETG.

## Builds

Saving `study.json` starts a build. A solve can take minutes, and you don't need to wait for it. After 15 s your turn
may end, and the next prompt says how the build went. To wait, call `mcp__molda__build_wait` with the study's `item`.
It waits at most 120 s, so call it again to keep waiting.

A failed build says what to try. The study's last good result stays on screen, marked stale.

**The person's own changes.** In the study's Study panel the person may change, without asking you, each load's size, a
force's way, `safety`, `mesh_mm` and the settings in the study's `making`. MOLDA writes the file for them. The next
prompt then says `The person changed <study>/study.json in limite's panel`: read the file again before you change it,
and keep their values unless they ask otherwise.

**A turned part.** Gravity is solved along the way the part stood. Turning the part doesn't solve the study again, so a
study with a gravity load then says `the part was turned since #4: build again`, and its checks read `Not checked`. Call
`mcp__molda__limite_rebuild` with `study`, or turn the part back.

**A lost face.** When an edit of the part leaves a face with no like, the build fails and says which load or fixed set
was on it. Look at the part's new build and name the face again, from what it is now. Don't guess it from where the old
one was, and ask the person if you can't tell. `study.json` has one `of_build` for all its faces. When you change it,
rewrite every face with its number in that build, including the ones that weren't lost. An old number can point at a
different face in the new build, and nothing will warn you. The failed build lists what the other faces are numbered
now.

## Reading the result

- `mcp__molda__limite_result` with `study` gives the newest good result: the factor, what governs, the largest stress
  and deflection and where they are, the faces as solved, and whether the part has changed since.
- `mcp__molda__limite_studies` lists every study, or with `part` that part's.
- `mcp__molda__look` gives you a picture of the study: the part coloured by stress and as it bends, with a legend.

A study holds when its factor, the limit over the governing stress, is at least its safety. Never say a part passes
without giving the factor. A printed part's result is an estimate: say so, with the reason the result gives. A result
for an older build of the part says nothing about the part as it is now.

Report what was solved: these faces held still and these loads, on this material. It doesn't cover other loads,
impact, repeated loading, heat, creep or the screws that hold the part.

## The person's requirements

A strength requirement of the person's belongs in the brief with a check, so it is checked again when the part changes.
Put it on the study, not on the part: `mcp__molda__entry_add` with `kind` `requirement`, `scope` the study's id, the
person's words in `text`, and `check`:

| `check` | `params` | It passes when |
| --- | --- | --- |
| `limite_holds` | `{}` | the factor is at least the study's safety |
| `limite_stress-under` | `{ "mpa": 20 }` | the governing stress is at most `mpa` |
| `limite_deflects-less` | `{ "mm": 1 }` | the largest deflection is at most `mm` |

A check reads `Not checked` while the part has a build the study hasn't solved. A printed part's verdict ends with
`(estimate)`. Take the limit from the person; don't make one up.

## Two print directions

To compare two ways of printing a part, make two studies of it with the same faces and loads, each with its own
`making.down`. `mcp__molda__limite_studies` with the part's id sets them side by side. Changing `making` here leaves
the part's `making.json` as it is. If the person picks a direction, change `making.json` too.
