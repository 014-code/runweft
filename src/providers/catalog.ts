// Pinned source model_capacity.py / doubao_understanding.py, read 2026-12-08.
// Provider ceilings, not per-task quotas or pricing. User overrides can lower
// limits and describe private endpoints; they cannot enlarge known ceilings.
export type ModelProfile = { window: number; input: number; output: number; media: ('image' | 'audio' | 'video')[]; automaticMediaRoute?: boolean }
const arkMedia: ModelProfile = { window: 262144, input: 229376, output: 131072, media: ['image', 'audio', 'video'], automaticMediaRoute: true }
export const modelCatalog: Record<string, ModelProfile> = {
  'doubao-seed-2-1-pro-260628': { window: 262144, input: 262144, output: 262144, media: ['image', 'video'], automaticMediaRoute: true },
  'doubao-seed-2-1-lite-260915': { window: 1048576, input: 1048576, output: 262144, media: ['image', 'audio', 'video'], automaticMediaRoute: true },
  'doubao-seed-2-0-lite-260428': arkMedia, 'doubao-seed-2-0-mini-260428': arkMedia,
  'doubao-seed-2-0-lite-260215': arkMedia, 'doubao-seed-2-0-mini-260215': arkMedia,
  'deepseek-v4-1-flash-261017': { window: 1048576, input: 1048576, output: 393216, media: ['image', 'video'] },
  'gpt-4.1': { window: 1047576, input: 1047576, output: 32768, media: ['image'] },
  'gpt-4.1-mini': { window: 1047576, input: 1047576, output: 32768, media: ['image'] },
  'gpt-4.1-nano': { window: 1047576, input: 1047576, output: 32768, media: ['image'] }
}
