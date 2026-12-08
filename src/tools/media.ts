import { z } from 'zod'
import { defineTool, type Registry } from './registry.ts'
import { mediaReference } from '../media.ts'
import path from 'node:path'

export function registerMedia(registry: Registry, maxBytes: number) {
  registry.add(defineTool('read_media', 'Select an actual local image/audio/video for the next model input. Validates bytes and version; returned metadata alone is not visual/audio understanding. A compatible model must accept its kind.',
    z.object({ path: z.string() }).strict(), async (args, context) => {
      const media = await mediaReference(path.resolve(context.cwd, args.path), `call:${context.callId}`, maxBytes, registry.policy)
      return { ok: true, output: { selected: media, note: 'Media is sent to the model on its next decision, not interpreted by this tool' }, media: [media] }
    }))
}
