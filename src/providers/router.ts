import type { Message, MediaReference, Provider } from '../contracts.ts'
import { ConfigSchema, type Config } from '../config.ts'
import type { AccessPolicy } from '../permissions.ts'
import { modelCatalog } from './catalog.ts'
import { OpenAIProvider } from './openai.ts'
import { ResponsesProvider } from './responses.ts'
import { uniqueMedia } from '../media.ts'

export class RoutedProvider implements Provider {
  readonly config: Config; readonly policy?: AccessPolicy
  private selected: Provider
  constructor(config: Config, policy?: AccessPolicy) { this.config = config; this.policy = policy; this.selected = this.make(config) }
  get identity() { return this.selected.identity }
  get inputBudgetBytes() { return this.selected.inputBudgetBytes }
  private make(config: Config): Provider { return config.protocol === 'responses' ? new ResponsesProvider(config, this.policy) : new OpenAIProvider(config, this.policy) }
  private route(media: MediaReference[]) {
    const required = new Set(media.map(item => item.kind)), supports = (types: string[]) => [...required].every(kind => types.includes(kind))
    if (supports(this.config.inputTypes)) return this.config
    const custom = this.config.mediaRoutes.find(route => supports(route.inputTypes))
    if (custom) return ConfigSchema.parse({ ...this.config, ...custom, baseUrl: custom.baseUrl ?? this.config.baseUrl, apiKey: custom.apiKey ?? this.config.apiKey })
    if (modelCatalog[this.config.model]?.automaticMediaRoute && new URL(this.config.baseUrl).hostname.includes('volces.com')) {
      for (const model of ['doubao-seed-2-0-lite-260428', 'doubao-seed-2-1-lite-260915', 'doubao-seed-2-1-pro-260628']) {
        const profile = modelCatalog[model]!
        if (supports(profile.media)) return ConfigSchema.parse({ ...this.config, model, protocol: 'chat', inputTypes: profile.media,
          contextWindow: profile.window, maxInputTokens: profile.input, maxOutputTokens: Math.min(this.config.maxOutputTokens, profile.output) })
      }
    }
    throw new Error(`Model ${this.config.model} does not support selected media; configure a compatible mediaRoutes entry. No model was dispatched.`)
  }
  prepare(messages: Message[]) { this.selected = this.make(this.route(uniqueMedia(messages))) }
  forRequest(messages: Message[]) { return this.make(this.route(uniqueMedia(messages))) }
  contextBudget(media: MediaReference[]) { return this.make(this.route(media)).contextBudget!(media) }
  complete(...args: Parameters<Provider['complete']>) { this.prepare(args[0]); return this.selected.complete(...args) }
}
