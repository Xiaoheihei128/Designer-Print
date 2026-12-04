/**
 * Gate A 专用同步 Promise。
 *
 * 目的：把 async/await 的 Promise 链变成同步调用，避免依赖 Jint 的事件循环。
 * 生产 bundle 会另行评估；本文件只用于 PoC。
 */
(function (global) {
  if (global.__OP_SYNC_PROMISE__) return

  var PENDING = 0
  var FULFILLED = 1
  var REJECTED = 2

  function SyncPromise(executor) {
    var self = this
    self._state = PENDING
    self._value = undefined
    self._error = undefined
    self._handlers = []

    function settle(state, value, error) {
      if (self._state !== PENDING) return
      self._state = state
      self._value = value
      self._error = error
      var handlers = self._handlers
      self._handlers = []
      for (var i = 0; i < handlers.length; i++) {
        handlers[i]()
      }
    }

    function resolve(value) {
      if (self._state !== PENDING) return
      if (value === self) {
        settle(REJECTED, undefined, new TypeError('Chaining cycle detected for promise'))
        return
      }
      if (value && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function') {
        try {
          value.then(resolve, reject)
        } catch (e) {
          reject(e)
        }
        return
      }
      settle(FULFILLED, value, undefined)
    }

    function reject(error) {
      settle(REJECTED, undefined, error)
    }

    try {
      executor(resolve, reject)
    } catch (e) {
      reject(e)
    }
  }

  SyncPromise.prototype.then = function (onFulfilled, onRejected) {
    var self = this
    return new SyncPromise(function (resolve, reject) {
      function run() {
        try {
          if (self._state === FULFILLED) {
            if (typeof onFulfilled !== 'function') {
              resolve(self._value)
              return
            }
            resolve(onFulfilled(self._value))
            return
          }
          if (typeof onRejected !== 'function') {
            reject(self._error)
            return
          }
          resolve(onRejected(self._error))
        } catch (e) {
          reject(e)
        }
      }
      if (self._state === PENDING) {
        self._handlers.push(run)
      } else {
        run()
      }
    })
  }

  SyncPromise.prototype.catch = function (onRejected) {
    return this.then(undefined, onRejected)
  }

  SyncPromise.prototype.finally = function (onFinally) {
    var self = this
    return self.then(
      function (value) {
        if (typeof onFinally === 'function') onFinally()
        return value
      },
      function (error) {
        if (typeof onFinally === 'function') onFinally()
        throw error
      },
    )
  }

  SyncPromise.resolve = function (value) {
    if (value instanceof SyncPromise) return value
    return new SyncPromise(function (resolve) { resolve(value) })
  }

  SyncPromise.reject = function (error) {
    return new SyncPromise(function (_resolve, reject) { reject(error) })
  }

  SyncPromise.all = function (items) {
    var arr = Array.prototype.slice.call(items || [])
    return new SyncPromise(function (resolve, reject) {
      var results = new Array(arr.length)
      var remaining = arr.length
      if (remaining === 0) {
        resolve(results)
        return
      }
      for (var i = 0; i < arr.length; i++) {
        (function (index) {
          SyncPromise.resolve(arr[index]).then(function (value) {
            results[index] = value
            remaining--
            if (remaining === 0) resolve(results)
          }, reject)
        })(i)
      }
    })
  }

  SyncPromise.race = function (items) {
    var arr = Array.prototype.slice.call(items || [])
    return new SyncPromise(function (resolve, reject) {
      if (arr.length === 0) return
      for (var i = 0; i < arr.length; i++) {
        SyncPromise.resolve(arr[i]).then(resolve, reject)
      }
    })
  }

  SyncPromise.allSettled = function (items) {
    var arr = Array.prototype.slice.call(items || [])
    return SyncPromise.all(arr.map(function (item) {
      return SyncPromise.resolve(item).then(
        function (value) { return { status: 'fulfilled', value: value } },
        function (reason) { return { status: 'rejected', reason: reason } },
      )
    }))
  }

  global.Promise = SyncPromise
  global.__OP_SYNC_PROMISE__ = true

  // 布局引擎里有一处遗留 console.log；Jint 没有默认 console。
  if (!global.console) {
    global.console = {
      log: function () {},
      info: function () {},
      warn: function () {},
      error: function () {},
      debug: function () {},
    }
  }
  if (typeof global.queueMicrotask !== 'function') {
    global.queueMicrotask = function (fn) { fn() }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this)
