import './types'
import { warn, error, isFunction } from './utils'
import { RB_ALL_EVENT, RB_TIPS_NO_SUBJECT } from './constant'

export type EventCellar = Record<string, Function[]>

const hasWindow = typeof window !== 'undefined'

export const APP_EVENT_MAP: Map<string, EventCellar> = !hasWindow
  ? new Map<string, EventCellar>()
  : window.__POWERED_BY_RB__
    ? window.__SANDBOX.inject.appEventObjMap
    : window.__RENDER_BOX_APP_EVENTS_CACHE__
      ? window.__RENDER_BOX_APP_EVENTS_CACHE__
      : (window.__RENDER_BOX_APP_EVENTS_CACHE__ = new Map<string, EventCellar>())

interface OnceWrapper extends Function {
  __rb_raw_fn__?: Function
}

export class EventBus {
  private readonly id: string
  private cellar: EventCellar

  constructor(id: string, preserveExisting = false) {
    this.id = id
    if (!preserveExisting) {
      this.$clear()
    }
    if (!APP_EVENT_MAP.has(this.id)) {
      APP_EVENT_MAP.set(this.id, {})
    }
    this.cellar = APP_EVENT_MAP.get(this.id)!
  }

  private ensureCellar(): EventCellar {
    if (!APP_EVENT_MAP.has(this.id)) {
      this.cellar = {}
      APP_EVENT_MAP.set(this.id, this.cellar)
    } else {
      this.cellar = APP_EVENT_MAP.get(this.id)!
    }
    return this.cellar
  }

  // Subscribe to a named event or wildcard listener
  public $on(event: string, fn: Function): EventBus
  public $on(fn: Function): EventBus // Wildcard listener receiving (eventName, ...args) on every $emit
  public $on(event: any, fn?: any): EventBus {
    if (isFunction(event) && !fn) {
      return this.$on(RB_ALL_EVENT, event)
    }
    if (!event || !isFunction(fn)) return this

    const cellar = this.ensureCellar()
    const cbs = cellar[event]
    if (!cbs) {
      cellar[event] = [fn]
      return this
    }
    if (!cbs.some((cb: OnceWrapper) => cb === fn || cb.__rb_raw_fn__ === fn)) {
      cbs.push(fn)
    }
    return this
  }

  // Subscribe to an event once
  public $once(event: string, fn: Function): EventBus {
    if (!event || !isFunction(fn)) return this
    const on: OnceWrapper = (...args: Array<any>) => {
      this.$off(event, on)
      fn(...args)
    }
    on.__rb_raw_fn__ = fn
    this.$on(event, on)
    return this
  }

  // Unsubscribe from an event
  public $off(event: string, fn: Function): EventBus
  public $off(fn: Function): EventBus
  public $off(event: any, fn?: any): EventBus {
    if (isFunction(event) && !fn) {
      return this.$off(RB_ALL_EVENT, event)
    }

    const cbs = this.cellar?.[event]
    if (!event || !cbs || !cbs.length) {
      warn(`${event} ${RB_TIPS_NO_SUBJECT}`)
      return this
    }

    let i = cbs.length
    while (i--) {
      const cb = cbs[i] as OnceWrapper
      if (cb === fn || cb.__rb_raw_fn__ === fn) {
        cbs.splice(i, 1)
        break
      }
    }
    if (cbs.length === 0) {
      delete this.cellar[event]
    }
    return this
  }

  // Emit an event across all buses
  public $emit(event: string, ...args: Array<any>): EventBus {
    const cbs: Function[] = []
    const allCbs: Function[] = []

    APP_EVENT_MAP.forEach((eventObj) => {
      if (eventObj[event]?.length) cbs.push(...eventObj[event])
      if (eventObj[RB_ALL_EVENT]?.length) allCbs.push(...eventObj[RB_ALL_EVENT])
    })

    if (!event || (cbs.length === 0 && allCbs.length === 0)) {
      warn(`${event} ${RB_TIPS_NO_SUBJECT}`)
    } else {
      for (let i = 0; i < cbs.length; i++) {
        try {
          cbs[i](...args)
        } catch (e) {
          error(e)
        }
      }
      for (let i = 0; i < allCbs.length; i++) {
        try {
          allCbs[i](event, ...args)
        } catch (e) {
          error(e)
        }
      }
    }
    return this
  }

  // Remove all listeners registered on this bus instance
  public $clear(): EventBus {
    const eventObj = APP_EVENT_MAP.get(this.id)
    if (eventObj) {
      Object.keys(eventObj).forEach((event) => delete eventObj[event])
    }
    return this
  }

  // Permanently remove this bus entry from APP_EVENT_MAP to prevent unbounded map growth
  public $destroy(): void {
    this.$clear()
    APP_EVENT_MAP.delete(this.id)
  }
}
