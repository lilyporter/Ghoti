import { useEffect, useState } from 'react'

export async function liveRequest(path, { method = 'GET', body, token, signal } = {}) {
  const headers = {}
  if (token) headers['X-Tablet-Token'] = token
  if (body && !(body instanceof Blob)) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(body)
  }
  const response = await fetch(`/api/live${path}`, { method, headers, body, signal, cache: 'no-store' })
  const data = await response.json()
  if (!response.ok) {
    const error = Error(typeof data.detail === 'string' ? data.detail : 'Could not complete that action.')
    error.status = response.status
    throw error
  }
  return data
}

export function useLive(path, token, interval = 500, requestTimeout = 0) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  useEffect(() => {
    if (!path) return
    let stopped = false
    let request, timer, timeout
    async function poll() {
      request = new AbortController()
      if (requestTimeout) timeout = setTimeout(() => request.abort(), requestTimeout)
      try {
        const value = await liveRequest(path, { token, signal: request.signal })
        if (!stopped) {
          setData(value)
          setError(null)
        }
      } catch (reason) {
        if (!stopped) setError(reason)
      } finally {
        clearTimeout(timeout)
        if (!stopped) timer = setTimeout(poll, interval)
      }
    }
    poll()
    return () => {
      stopped = true
      request?.abort()
      clearTimeout(timer)
      clearTimeout(timeout)
    }
  }, [path, token, interval, requestTimeout])
  return [data, error]
}
