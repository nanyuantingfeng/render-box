export const ric: (callback: IdleRequestCallback, options?: IdleRequestOptions) => number =
  typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function'
    ? window.requestIdleCallback.bind(window)
    : function (fn: IdleRequestCallback) {
        const start = Date.now()
        return setTimeout(
          () =>
            fn({
              didTimeout: false,
              timeRemaining: () => Math.max(0, 50 - (Date.now() - start)),
            }),
          1
        ) as unknown as number
      }

export const cic: (handle: number) => void =
  typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function'
    ? window.cancelIdleCallback.bind(window)
    : function (handle: number) {
        clearTimeout(handle)
      }
