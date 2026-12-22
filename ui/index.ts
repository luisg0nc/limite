// limite's side in the app's window: what it draws over a study in 3D, and the two panels beside it. It imports the SDK's UI
// side, its own files, and of its main side the types and the words of its numbers: all it reaches the app through is the
// host `activate` is handed.

import type { UiHost } from '@molda/sdk/ui'
import { registerLayer } from './layer'
import { resultPanel } from './panel'
import { studyPanel } from './study'

export function activate(host: UiHost): void {
  // As the manifest lists it.
  host.panels.register('study', 'result', resultPanel(host))
  host.panels.register('study', 'study', studyPanel(host))
  registerLayer(host)
}
