import { EventBus } from './event'

export * from './api'
export * from './types'
export {
  preloadAsset,
  clearAssetCache,
  setAssetCacheLimit,
  getAssetCacheLimit,
  setAssetCacheMaxBytes,
  getAssetCacheMaxBytes,
  getAssetCacheBytes,
} from './entry'
export { EventBus } from './event'

/**
 * Default host-side global EventBus singleton (preserving existing listeners) for bidirectional host <-> sub-app communication via `$provide.bus`.
 */
export const bus = new EventBus('__RENDER_BOX_HOST__', true)

/**
 * Create a namespaced EventBus instance.
 */
export function createBus(id: string, preserveExisting = true): EventBus {
  return new EventBus(id, preserveExisting)
}
