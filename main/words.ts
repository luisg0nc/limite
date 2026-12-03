// How a study's numbers are said, which its verdict and what changed between two solves say alike.

import type { Vec3 } from '@molda/sdk'

export const figure = (n: number): string => String(Number(n.toPrecision(3)))

/** The words with a capital, as they start a sentence. */
export const sentence = (words: string): string => `${words.charAt(0).toUpperCase()}${words.slice(1)}`

/** Cut short, never rounded up: a factor short of what is needed must not read as enough. */
export function factorWords(factor: number): string {
  const places = factor < 1 ? 2 : 1
  return (Math.floor(factor * 10 ** places + 1e-9) / 10 ** places).toFixed(places)
}

const AXES = ['x', 'y', 'z']

/** A unit vector as a person reads it: `-z` along an axis, else its three numbers. */
export function wayWords(way: Vec3): string {
  const rounded = way.map((n) => Number(n.toFixed(3)) + 0)
  const along = rounded.findIndex((n) => Math.abs(n) === 1)
  return along >= 0 && rounded.every((n, i) => i === along || n === 0) ? `${rounded[along]! > 0 ? '+' : '-'}${AXES[along]!}` : `(${rounded.join(', ')})`
}
