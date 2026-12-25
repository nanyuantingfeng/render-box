import { addSandboxCacheWithOptions, addSandboxCacheWithSandbox, deleteSandboxById, getOptionsById, getSandboxById, ID_TO_SANDBOX_CACHE } from '../src/common'
import { APP_EVENT_MAP, EventBus } from '../src/event'

describe('common cache helpers', () => {
  beforeEach(() => {
    ID_TO_SANDBOX_CACHE.clear()
  })

  test('stores and reads options and sandbox instances by id', () => {
    const sandbox = { id: 'demo' } as any
    const options = { name: 'demo', url: 'https://example.com/app' } as any

    addSandboxCacheWithOptions('demo', options)
    addSandboxCacheWithSandbox('demo', sandbox)

    expect(getOptionsById('demo')).toBe(options)
    expect(getSandboxById('demo')).toBe(sandbox)
  })

  test('deleteSandboxById preserves setup options by default and clears all when clearOptions is true', () => {
    const sandbox = { id: 'demo' } as any
    const options = { name: 'demo', url: 'https://example.com/app' } as any

    addSandboxCacheWithOptions('demo', options)
    addSandboxCacheWithSandbox('demo', sandbox)
    deleteSandboxById('demo')

    expect(getSandboxById('demo')).toBeNull()
    expect(getOptionsById('demo')).toBe(options)
    expect(ID_TO_SANDBOX_CACHE.has('demo')).toBe(true)

    deleteSandboxById('demo', true)
    expect(getOptionsById('demo')).toBeNull()
    expect(ID_TO_SANDBOX_CACHE.has('demo')).toBe(false)

    // Entry without options is removed completely even without clearOptions
    addSandboxCacheWithSandbox('ephemeral', sandbox)
    deleteSandboxById('ephemeral')
    expect(ID_TO_SANDBOX_CACHE.has('ephemeral')).toBe(false)
  })
})

describe('EventBus', () => {
  beforeEach(() => {
    APP_EVENT_MAP.clear()
  })

  test('emits named events across app buses', () => {
    const first = new EventBus('first')
    const second = new EventBus('second')
    const firstListener = vi.fn()
    const secondListener = vi.fn()

    first.$on('ping', firstListener)
    second.$on('ping', secondListener)
    first.$emit('ping', 1, 2)

    expect(firstListener).toHaveBeenCalledWith(1, 2)
    expect(secondListener).toHaveBeenCalledWith(1, 2)
  })

  test('supports global listeners registered without an explicit event', () => {
    const bus = new EventBus('demo')
    const listener = vi.fn()

    bus.$on(listener)
    bus.$emit('created', { ok: true })

    expect(listener).toHaveBeenCalledWith('created', { ok: true })
  })

  test('supports once listeners and explicit off', () => {
    const bus = new EventBus('demo')
    const listener = vi.fn()
    const persistent = vi.fn()

    bus.$once('only-once', listener)
    bus.$on('persist', persistent)

    bus.$emit('only-once', 1)
    bus.$emit('only-once', 2)
    bus.$emit('persist', 3)
    bus.$off('persist', persistent)
    bus.$emit('persist', 4)

    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith(1)
    expect(persistent).toHaveBeenCalledTimes(1)
    expect(persistent).toHaveBeenCalledWith(3)
  })

  test('clear removes listeners for the current bus only', () => {
    const first = new EventBus('first')
    const second = new EventBus('second')
    const firstListener = vi.fn()
    const secondListener = vi.fn()

    first.$on('ping', firstListener)
    second.$on('ping', secondListener)
    first.$clear()
    second.$emit('ping', 'value')

    expect(firstListener).not.toHaveBeenCalled()
    expect(secondListener).toHaveBeenCalledWith('value')
  })

  test('$once listener can be cancelled via $off with original callback', () => {
    const bus = new EventBus('demo')
    const onceFn = vi.fn()

    bus.$once('evt', onceFn)
    bus.$off('evt', onceFn)
    bus.$emit('evt', 123)

    expect(onceFn).not.toHaveBeenCalled()
  })

  test('$emit isolates listener exceptions so remaining listeners still fire', () => {
    const bus = new EventBus('demo')
    const second = vi.fn()
    const wildcard = vi.fn()

    bus.$on('boom', () => {
      throw new Error('listener error')
    })
    bus.$on('boom', second)
    bus.$on(wildcard)

    expect(() => bus.$emit('boom', 'ok')).not.toThrow()
    expect(second).toHaveBeenCalledWith('ok')
    expect(wildcard).toHaveBeenCalledWith('boom', 'ok')
  })

  test('$destroy deletes entry from APP_EVENT_MAP to prevent unbounded map growth', () => {
    const bus = new EventBus('dynamic-id')
    bus.$on('evt', () => {})
    expect(APP_EVENT_MAP.has('dynamic-id')).toBe(true)

    bus.$destroy()
    expect(APP_EVENT_MAP.has('dynamic-id')).toBe(false)
  })
})
