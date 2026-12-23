/**
 * Sanitized STT error classification shared by api.ts, SarvamVadCapture,
 * and RoutiqAssist. Never exposes API keys, auth headers, or raw bodies.
 */
import type { TranscribeResponse } from '../../types'

export type SttErrorCategory =
  | 'invalid_audio'
  | 'invalid_request'
  | 'auth_error'
  | 'not_found'
  | 'rate_limited'
  | 'provider_error'
  | 'network_error'
  | 'timeout'
  | 'empty_transcript'
  | 'provider_fallback'

export interface SttErrorInfo {
  category: SttErrorCategory
  httpStatus: number | null
  userMessage: string
  detail: string
  retryable: boolean
}

export class SttHttpError extends Error {
  readonly status: number
  readonly category: SttErrorCategory

  constructor(status: number, category: SttErrorCategory, message: string) {
    super(message)
    this.name = 'SttHttpError'
    this.status = status
    this.category = category
  }
}

export function classifySttStatus(status: number): SttErrorCategory {
  if (status === 400) return 'invalid_request'
  if (status === 401 || status === 403) return 'auth_error'
  if (status === 404) return 'not_found'
  if (status === 429) return 'rate_limited'
  if (status >= 500) return 'provider_error'
  return 'provider_error'
}

export function sttUserMessage(category: SttErrorCategory, httpStatus: number | null = null): string {
  switch (category) {
    case 'auth_error':
      return 'Speech service authentication failed. Please check server configuration.'
    case 'not_found':
      return 'Speech endpoint is misconfigured. Please check server setup.'
    case 'rate_limited':
      return 'Speech service is busy right now. Please try again in a moment.'
    case 'timeout':
      return 'Speech transcription timed out. Please speak again.'
    case 'network_error':
      return 'Network issue reaching speech service. Please try again.'
    case 'invalid_audio':
    case 'invalid_request':
      return 'Audio could not be processed. Please speak clearly and try again.'
    case 'empty_transcript':
      return 'No speech was detected. Please try again.'
    case 'provider_error':
      return httpStatus != null
        ? `Speech service error (${httpStatus}). Please try again.`
        : 'Speech service is temporarily unavailable. Please try again.'
    case 'provider_fallback':
      return 'Speech provider unavailable. Please try again.'
  }
}

export function classifySttResponse(res: TranscribeResponse): SttErrorInfo {
  const httpStatus = typeof res.http_status === 'number' ? res.http_status : null
  const rawCode = (res.error_code || '').toLowerCase()
  let category: SttErrorCategory
  if (rawCode === 'invalid_audio') category = 'invalid_audio'
  else if (rawCode === 'invalid_request') category = 'invalid_request'
  else if (rawCode === 'auth_error') category = 'auth_error'
  else if (rawCode === 'not_found') category = 'not_found'
  else if (rawCode === 'rate_limited') category = 'rate_limited'
  else if (rawCode === 'timeout') category = 'timeout'
  else if (rawCode === 'network_error') category = 'network_error'
  else if (rawCode === 'provider_error') category = 'provider_error'
  else if (httpStatus != null) category = classifySttStatus(httpStatus)
  else if (res.source === 'browser' && res.fallback) category = 'provider_fallback'
  else if (res.source === 'error') category = 'provider_error'
  else category = 'empty_transcript'

  return {
    category,
    httpStatus,
    userMessage: sttUserMessage(category, httpStatus),
    detail: res.fallback_reason || rawCode || res.source,
    retryable: category === 'rate_limited' || category === 'timeout' || category === 'network_error' || category === 'provider_error',
  }
}

export function classifySttError(error: unknown): SttErrorInfo {
  if (error instanceof SttHttpError) {
    return {
      category: error.category,
      httpStatus: error.status,
      userMessage: sttUserMessage(error.category, error.status),
      detail: `http_${error.status}`,
      retryable: error.status === 429 || error.status >= 500,
    }
  }
  const message = error instanceof Error ? error.message : String(error ?? '')
  const statusMatch = /\bAPI\s+(\d{3})\b/i.exec(message)
  if (statusMatch) {
    const status = Number(statusMatch[1])
    const category = classifySttStatus(status)
    return {
      category,
      httpStatus: status,
      userMessage: sttUserMessage(category, status),
      detail: `http_${status}`,
      retryable: status === 429 || status >= 500,
    }
  }
  if (/timeout|timed out|abort/i.test(message)) {
    return {
      category: 'timeout',
      httpStatus: null,
      userMessage: sttUserMessage('timeout'),
      detail: 'timeout',
      retryable: true,
    }
  }
  if (/failed to fetch|network|load failed|connection/i.test(message)) {
    return {
      category: 'network_error',
      httpStatus: null,
      userMessage: sttUserMessage('network_error'),
      detail: 'network_error',
      retryable: true,
    }
  }
  return {
    category: 'provider_error',
    httpStatus: null,
    userMessage: sttUserMessage('provider_error'),
    detail: 'unknown_error',
    retryable: true,
  }
}
