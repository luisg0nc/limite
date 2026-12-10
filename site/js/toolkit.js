// limite's pieces on the bench: where each lies, which cable plugs it in and when, what it shows as the words reach
// it, and the core's life: a beam held at a wall, loaded until it bends, with its stress drawn as fringes.
// js/bench.js, the same on each toolkit's site, reads this. Nothing here is fetched and nothing is kept.
window.BENCH = (() => {
  'use strict'
  const FULL = 196

  // The beam, drawn, not solved. A cantilever of length L with a load at its end: by beam theory the bending stress at
  // (x, y) goes as (L - x) times |y|, so its fringes are hyperbolas that fan out from the wall, and the end sinks as
  // x² (3L - x). The bend is drawn larger than it is, as limite draws it. `load` is 0 to 1 of the 196 N.
  const B = { x0: 34, x1: 352, yc: 58, hh: 18, sink: 44 }
  const LEVELS = [0.12, 0.24, 0.36, 0.48, 0.6, 0.72, 0.84, 1.01]
  const f = n => n.toFixed(1)
  function geometry (load) {
    const L = B.x1 - B.x0
    const xs = []
    for (let i = 0; i <= 48; i++) xs.push(B.x0 + (L * i) / 48)
    const v = x => { const u = (x - B.x0) / L; return B.sink * load * u * u * (3 - u) / 2 }
    // How high in the beam (0 to hh) the stress reaches level `l`, at x.
    const reach = (l, x) => (load <= 0 ? B.hh : Math.min(B.hh, (l * B.hh * L) / (load * Math.max(0.001, B.x1 - x))))
    const pt = (x, y, side) => `${f(x)} ${f(B.yc + v(x) - side * y)}`
    const band = (a, b, side) => {
      const out = xs.map(x => pt(x, reach(b, x), side))
      const inn = xs.slice().reverse().map(x => pt(x, reach(a, x), side))
      return `M${out.join('L')}L${inn.join('L')}Z`
    }
    const fringes = []
    for (let k = 0; k < LEVELS.length - 1; k++) {
      const op = (0.16 + 0.84 * ((k + 1) / (LEVELS.length - 1))).toFixed(2)
      fringes.push(`<path d="${band(LEVELS[k], LEVELS[k + 1], 1)}${band(LEVELS[k], LEVELS[k + 1], -1)}" fill-opacity="${op}"/>`)
    }
    const top = xs.map(x => pt(x, B.hh, 1)).join('L'), bottom = xs.slice().reverse().map(x => pt(x, B.hh, -1)).join('L')
    const tip = { x: B.x1, y: B.yc + v(B.x1) }
    const arrow = 18 + 30 * load
    return {
      body: `M${top}L${bottom}Z`,
      fringes: fringes.join(''),
      arrow: `M${f(tip.x - 4)} ${f(tip.y - B.hh - arrow - 6)}H${f(tip.x + 4)}V${f(tip.y - B.hh - 18)}H${f(tip.x + 10)}L${f(tip.x)} ${f(tip.y - B.hh - 4)}L${f(tip.x - 10)} ${f(tip.y - B.hh - 18)}H${f(tip.x - 4)}Z`,
      tip: `translate(${f(tip.x)} ${f(tip.y)})`,
      peak: `translate(${f(B.x0 + 2)} ${f(B.yc - B.hh)})`
    }
  }
  function draw (core, load) {
    const g = geometry(load)
    core.querySelector('.beam-body').setAttribute('d', g.body)
    core.querySelector('.fringes').innerHTML = g.fringes
    core.querySelector('.load').setAttribute('d', g.arrow)
    core.querySelector('.tip-mark').setAttribute('transform', g.tip)
    const n = Math.round(load * FULL)
    core.querySelector('[data-verdict]').textContent = n >= FULL ? '196 N on the end of the arm' : `Loading: ${n} N`
    core.classList.toggle('busy', n < FULL)
  }

  function alive (core) {
    const ease = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
    // One turn: the load comes on, stays, goes off, and the beam rests. Seconds.
    const ON = 2.8, HOLD = 2.6, OFF = 1.2, REST = 0.8, TURN = ON + HOLD + OFF + REST
    let raf = 0, t0 = 0
    function tick (now) {
      const t = ((now - t0) / 1000) % TURN
      const load = t < ON ? ease(t / ON) : t < ON + HOLD ? 1 : t < ON + HOLD + OFF ? 1 - ease((t - ON - HOLD) / OFF) : 0
      draw(core, load)
      raf = requestAnimationFrame(tick)
    }
    return {
      start () { t0 = performance.now(); raf = requestAnimationFrame(tick) },
      stop () { cancelAnimationFrame(raf); draw(core, 1) }
    }
  }

  const viewTo = (api, stress, bent) => {
    const el = api.el('views')
    el.classList.toggle('no-stress', !stress); el.classList.toggle('no-bent', !bent)
    const [a, b] = api.$$('[data-views] span', el)
    a.classList.toggle('on', stress); b.classList.toggle('on', bent)
  }
  const checkTo = (api, st) => { api.$('.entry').dataset.state = st }
  const buildTo = (api, n) => {
    const el = api.el('builds')
    el.dataset.at = n
    api.$('[data-part-build]', el).textContent = n ? '#13' : '#12'
    api.$('[data-study-says]', el).textContent = n === 1 ? 'Solving again' : n === 2 ? 'Solved, of #13' : 'Solved, of #12'
  }
  const meshTo = (api, m) => {
    api.$('.knob-mark').style.transform = `rotate(${m ? 50 : 0}deg)`
    api.$$('.skin tr[data-mesh]').forEach(tr => tr.classList.toggle('on', tr.dataset.mesh === (m ? '4' : '2')))
    api.$('[data-mesh-says]').textContent = m ? '4 mm, much coarser than the walls' : '2 mm, the usual'
  }

  return {
    core: 'study',
    board: [1180, 1040],
    geometry,
    lay: {
      study: { x: 330, y: 330, cx: 550, cy: 465, r: 0, s: 1 },
      part: { x: 30, y: 40, cx: 480, cy: 440, r: -6, s: 0.82 },
      faces: { x: 30, y: 320, cx: 470, cy: 500, r: 4, s: 0.82 },
      mesh: { x: 30, y: 640, cx: 500, cy: 480, r: -3, s: 0.82 },
      views: { x: 415, y: 20, cx: 560, cy: 430, r: 2, s: 0.82 },
      making: { x: 415, y: 700, cx: 590, cy: 520, r: -2, s: 0.82 },
      result: { x: 880, y: 30, cx: 630, cy: 440, r: 5, s: 0.82 },
      check: { x: 880, y: 390, cx: 640, cy: 520, r: 4, s: 0.82 },
      builds: { x: 880, y: 620, cx: 560, cy: 515, r: -4, s: 0.82 },
      molda: { x: 420, y: 930, cx: 550, cy: 975, r: 0, s: 1 }
    },
    order: ['part', 'faces', 'making', 'views', 'result', 'check', 'builds', 'mesh'],
    cables: [
      { from: 'part', fs: 'right', fa: 0.5, to: 'study', ts: 'left', ta: 0.24, at: 1 },
      { from: 'faces', fs: 'right', fa: 0.5, to: 'study', ts: 'left', ta: 0.52, at: 2 },
      { from: 'making', fs: 'top', fa: 0.5, to: 'study', ts: 'bottom', ta: 0.5, at: 3 },
      { from: 'views', fs: 'bottom', fa: 0.5, to: 'study', ts: 'top', ta: 0.5, at: 4 },
      { from: 'result', fs: 'left', fa: 0.5, to: 'study', ts: 'right', ta: 0.24, at: 5 },
      { from: 'check', fs: 'left', fa: 0.5, to: 'study', ts: 'right', ta: 0.56, at: 6, check: true },
      { from: 'builds', fs: 'left', fa: 0.5, to: 'study', ts: 'bottom', ta: 0.86, at: 7 },
      { from: 'mesh', fs: 'right', fa: 0.3, to: 'study', ts: 'left', ta: 0.82, at: 8 }
    ],
    focus: [['study'], ['study', 'part'], ['faces'], ['making'], ['views'], ['result'], ['check'], ['builds'], ['mesh'], ['molda', 'study']],
    checkAt: 6.05,
    alive,

    step (s, set, api) {
      set('views', s < 3.9 ? 0 : s < 4.15 ? 1 : s < 4.4 ? 2 : 0, v => viewTo(api, v !== 2, v !== 1))
      set('check', s >= 6.05 ? 'passing' : 'unchecked', st => checkTo(api, st))
      set('build', s < 6.8 ? 0 : s < 7.05 ? 1 : 2, n => buildTo(api, n))
      set('mesh', s > 7.9 && s < 8.4 ? 1 : 0, m => meshTo(api, m))
    },
    reset (api) { viewTo(api, true, true); checkTo(api, 'passing'); buildTo(api, 2); meshTo(api, 0) },
    seen (id, on, api) {
      if (!on) return this.reset(api)
      if (id === 'views') api.play(id, [[1500, () => viewTo(api, true, false)], [1500, () => viewTo(api, false, true)], [1500, () => viewTo(api, true, true)]])
      if (id === 'check') api.play(id, [[10, () => checkTo(api, 'unchecked')], [1800, () => checkTo(api, 'passing')], [3000, () => {}]])
      if (id === 'builds') api.play(id, [[10, () => buildTo(api, 0)], [1200, () => buildTo(api, 1)], [1500, () => buildTo(api, 2)], [3000, () => {}]])
      if (id === 'mesh') api.play(id, [[1400, () => meshTo(api, 1)], [2200, () => meshTo(api, 0)], [1400, () => {}]])
    }
  }
})()
