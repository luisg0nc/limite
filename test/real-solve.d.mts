// Types of the pure helpers of the check by hand against the real engine, for their test.

export const IMAGE_PYTHON: string
export const USAGE: string
export function parseArgs(argv: string[]): { keep: string | null; image: string | null }
export function containerRun(spec: {
  runtime: string
  image: string
  name: string
  user: { uid: number; gid: number }
  mounts: Array<{ path: string; mode: 'ro' | 'rw' }>
  env: Record<string, string>
  workdir: string
  command: string[]
}): string[]
export function main(argv: string[]): Promise<void>
