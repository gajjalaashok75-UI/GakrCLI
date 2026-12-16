import { isInstallable } from '../../voice/stt/catalog.js'
import type { SttModelDescriptor } from '../../voice/stt/types.js'

export type ModelStatusKind =
  | 'blocked'
  | 'engine-pending'
  | 'enabled'
  | 'installed'
  | 'not-downloaded'

export type ModelAction = 'Download' | 'Back' | 'Enable' | 'Disable' | 'Delete'

export function modelStatus(
  model: SttModelDescriptor,
  installed: boolean,
  active: boolean,
): ModelStatusKind {
  if (!isInstallable(model)) {
    return model.status === 'blocked' ? 'blocked' : 'engine-pending'
  }
  if (active) return 'enabled'
  if (installed) return 'installed'
  return 'not-downloaded'
}

const LABELS: Record<ModelStatusKind, string> = {
  blocked: 'blocked',
  'engine-pending': 'engine pending',
  enabled: 'enabled',
  installed: 'installed',
  'not-downloaded': 'not downloaded',
}

export function statusLabel(status: ModelStatusKind): string {
  return LABELS[status]
}

export function modelActions(status: ModelStatusKind): ModelAction[] {
  switch (status) {
    case 'enabled':
      return ['Disable', 'Delete', 'Back']
    case 'installed':
      return ['Enable', 'Delete', 'Back']
    case 'not-downloaded':
      return ['Download', 'Back']
    case 'blocked':
    case 'engine-pending':
      return ['Back']
  }
}

/** Only a fully installed model may be enabled. */
export function canEnable(status: ModelStatusKind): boolean {
  return status === 'installed' || status === 'enabled'
}

export function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0
  return Math.min(Math.max(index, 0), length - 1)
}

/** The line shown under the model's runtime: is inference ready to run? */
export function runtimeHint(runtimeInstalled: boolean): string {
  return runtimeInstalled
    ? 'ONNX runtime installed'
    : 'ONNX runtime installs with the first download'
}
