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

export function useLive(path, token, interval = 500) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    let timer
    async function poll() {
      try {
        const value = await liveRequest(path, { token, signal: controller.signal })
        if (!controller.signal.aborted) {
          setData(value)
          setError(null)
        }
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason)
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, interval)
      }
    }
    poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [path, token, interval])
  return [data, error]
}
