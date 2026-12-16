import type { SttModelDescriptor, SttModelId } from './types.js'

/**
 * The five built-in STT models. `downloadMb` is the quantized artifact subset
 * the runtime actually fetches (measured against the Hugging Face API on
 * 2026-12-15), not the full repository size — the Moonshine repos ship every
 * precision and total 2 GB.
 */
export const STT_MODELS: readonly SttModelDescriptor[] = [
  {
    id: 'moonshine-tiny',
    displayName: 'Moonshine Tiny',
    family: 'Moonshine',
    params: '~26M',
    downloadMb: 32,
    license: 'MIT',
    licenseNote: 'onnx-community/moonshine-tiny-ONNX',
    languages: ['English'],
    autoLanguageDetect: false,
    speed: 'Very fast',
    accuracy: 'Good accuracy',
    streaming: 'poll-redecode',
    profile: { intervalMs: 750, minAudioMs: 400, skipAgreement: true },
    engineId: 'moonshine-onnx',
    engineStatus: 'implemented',
    repo: 'onnx-community/moonshine-tiny-ONNX',
    revision: 'main',
    recommended: true,
    status: 'available',
    description:
      'Smallest English model. Fastest to load and the quickest first partial; best choice on low-resource machines.',
  },
  {
    id: 'moonshine-base',
    displayName: 'Moonshine Base',
    family: 'Moonshine',
    params: '~58M',
    downloadMb: 67,
    license: 'MIT',
    licenseNote: 'onnx-community/moonshine-base-ONNX',
    languages: ['English'],
    autoLanguageDetect: false,
    speed: 'Very fast',
    accuracy: 'Very high accuracy',
    streaming: 'poll-redecode',
    profile: { intervalMs: 750, minAudioMs: 400, skipAgreement: true },
    engineId: 'moonshine-onnx',
    engineStatus: 'implemented',
    repo: 'onnx-community/moonshine-base-ONNX',
    revision: 'main',
    recommended: false,
    status: 'available',
    description:
      'Larger Moonshine variant. Same streaming behaviour as Tiny with better accuracy for a modest size increase.',
  },
  {
    id: 'parakeet-tdt-0.6b-v2',
    displayName: 'Parakeet TDT 0.6B v2',
    family: 'NVIDIA Parakeet',
    params: '600M',
    downloadMb: 661,
    license: 'CC BY 4.0',
    licenseNote: 'istupakov/parakeet-tdt-0.6b-v2-onnx (int8 encoder subset)',
    languages: ['English'],
    autoLanguageDetect: false,
    speed: 'Very fast',
    accuracy: 'Very high accuracy',
    streaming: 'stateful-chunk',
    profile: { intervalMs: 500, minAudioMs: 400, skipAgreement: true },
    engineId: 'parakeet-tdt-onnx',
    engineStatus: 'pending',
    repo: 'istupakov/parakeet-tdt-0.6b-v2-onnx',
    revision: 'main',
    recommended: false,
    status: 'available',
    description:
      'English FastConformer transducer with token-and-duration decoding. Needs at least 2 GB RAM to load.',
  },
  {
    id: 'parakeet-tdt-0.6b-v3',
    displayName: 'Parakeet TDT 0.6B v3',
    family: 'NVIDIA Parakeet',
    params: '600M',
    downloadMb: 670,
    license: 'CC BY 4.0',
    licenseNote: 'istupakov/parakeet-tdt-0.6b-v3-onnx (int8 encoder subset)',
    languages: [
      'Bulgarian',
      'Croatian',
      'Czech',
      'Danish',
      'Dutch',
      'English',
      'Estonian',
      'Finnish',
      'French',
      'German',
      'Greek',
      'Hungarian',
      'Italian',
      'Latvian',
      'Lithuanian',
      'Maltese',
      'Polish',
      'Portuguese',
      'Romanian',
      'Russian',
      'Slovak',
      'Slovenian',
      'Spanish',
      'Swedish',
      'Ukrainian',
    ],
    languageNote: '25 European languages (verified from the model card).',
    autoLanguageDetect: false,
    speed: 'Very fast',
    accuracy: 'Very high accuracy',
    streaming: 'stateful-chunk',
    profile: { intervalMs: 500, minAudioMs: 400, skipAgreement: true },
    engineId: 'parakeet-tdt-onnx',
    engineStatus: 'pending',
    repo: 'istupakov/parakeet-tdt-0.6b-v3-onnx',
    revision: 'main',
    recommended: false,
    status: 'available',
    description:
      'Multilingual European FastConformer transducer. Needs at least 2 GB RAM to load.',
  },
  {
    id: 'nemotron-3.5-asr-streaming',
    displayName: 'Nemotron 3.5 ASR Streaming',
    family: 'NVIDIA Nemotron',
    params: '600M',
    downloadMb: 793,
    license: 'OpenMDW-1.1',
    licenseNote:
      'Upstream weights are OpenMDW-1.1. The ONNX export is tagged MIT, which does not relicense the weights.',
    languages: [
      'Multilingual (40 language-locales)',
      '32 locales transcribe out of the box; 8 require fine-tuning',
    ],
    languageNote:
      'Verified from the model card: 19 transcription-ready + 13 broad-coverage locales; automatic language detection supported.',
    autoLanguageDetect: true,
    speed: 'Fast',
    accuracy: 'High accuracy',
    streaming: 'native-chunked',
    profile: { intervalMs: 280, minAudioMs: 560, skipAgreement: true },
    engineId: 'nemotron-rnnt-onnx',
    engineStatus: 'pending',
    repo: 'onnx-community/nemotron-3.5-asr-streaming-0.6b-onnx-int4',
    revision: 'main',
    recommended: false,
    status: 'blocked',
    blockedReason:
      'Not downloadable yet: the int4 export keeps its weights in external .onnx.data sidecars and its streaming API is not wired into this build.',
    description:
      'Cache-aware streaming RNNT with language-ID conditioning and automatic language detection.',
  },
]

export function getSttModel(id: string): SttModelDescriptor | undefined {
  return STT_MODELS.find(m => m.id === id)
}

export function isSttModelId(value: unknown): value is SttModelId {
  return typeof value === 'string' && STT_MODELS.some(m => m.id === value)
}

/** A model can be installed only when it is not blocked and its engine exists. */
export function isInstallable(model: SttModelDescriptor): boolean {
  return model.status === 'available' && model.engineStatus === 'implemented'
}

export function installBlockReason(model: SttModelDescriptor): string | null {
  if (model.status === 'blocked') return model.blockedReason ?? 'Blocked.'
  if (model.engineStatus === 'pending') {
    return `The ${model.family} inference engine is not implemented yet.`
  }
  return null
}
