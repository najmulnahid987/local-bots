import { describe, it, expect } from 'vitest'
import {
  OLLAMA_DEFAULT_BASE_URL,
  assertNoOllamaRedirect,
  buildValidatedOllamaApiUrl,
  validateOllamaBaseUrl
} from './endpoint-security'
import { ProviderAdapterError } from './errors'

describe('Ollama Loopback Endpoint Security', () => {
  it('accepts and normalizes valid loopback HTTP endpoints', () => {
    expect(validateOllamaBaseUrl()).toBe(OLLAMA_DEFAULT_BASE_URL)
    expect(validateOllamaBaseUrl('')).toBe(OLLAMA_DEFAULT_BASE_URL)
    expect(validateOllamaBaseUrl('http://127.0.0.1:11434')).toBe('http://127.0.0.1:11434')
    expect(validateOllamaBaseUrl('http://127.0.0.1:11434/')).toBe('http://127.0.0.1:11434')
    expect(validateOllamaBaseUrl('http://127.0.0.1')).toBe('http://127.0.0.1:11434')
    expect(validateOllamaBaseUrl('http://localhost:11434')).toBe('http://localhost:11434')
    expect(validateOllamaBaseUrl('http://LOCALHOST')).toBe('http://localhost:11434')
    expect(validateOllamaBaseUrl('http://[::1]:11434')).toBe('http://[::1]:11434')
    expect(validateOllamaBaseUrl('http://127.0.0.1:11500')).toBe('http://127.0.0.1:11500')
  })

  it('builds validated API URLs strictly on loopback', () => {
    expect(buildValidatedOllamaApiUrl('http://127.0.0.1:11434', '/api/tags')).toBe(
      'http://127.0.0.1:11434/api/tags'
    )
    expect(buildValidatedOllamaApiUrl('http://localhost:11434/', '/api/chat')).toBe(
      'http://localhost:11434/api/chat'
    )
  })

  it('rejects arbitrary remote HTTP, HTTPS, private LAN, and non-loopback addresses', () => {
    const forbiddenEndpoints = [
      'https://127.0.0.1:11434',
      'http://api.openai.com',
      'https://ollama.example.com',
      'http://example.com:11434',
      'http://192.168.1.100:11434',
      'http://10.0.0.5:11434',
      'http://172.16.0.10:11434',
      'http://169.254.169.254:11434',
      'http://0.0.0.0:11434',
      'http://127.0.0.2:11434',
      'http://localhost.evil.com:11434',
      'http://127.0.0.1.nip.io:11434',
      'http://user:pass@127.0.0.1:11434',
      'http://127.0.0.1:11434/proxy',
      'http://127.0.0.1:11434?redirect=evil',
      'http://127.0.0.1:11434#frag',
      'http://127.0.0.1:99999',
      'file:///etc/passwd',
      'ws://127.0.0.1:11434',
      'not-a-url'
    ]

    for (const bad of forbiddenEndpoints) {
      expect(() => validateOllamaBaseUrl(bad), `Expected rejection for ${bad}`).toThrow(
        ProviderAdapterError
      )
    }
  })

  it('blocks unexpected HTTP redirect responses', () => {
    expect(() => assertNoOllamaRedirect({ status: 302, redirected: false })).toThrow(/redirect/i)
    expect(() => assertNoOllamaRedirect({ status: 307, redirected: false })).toThrow(/redirect/i)
    expect(() => assertNoOllamaRedirect({ status: 200, redirected: true })).toThrow(/redirect/i)
    expect(() => assertNoOllamaRedirect({ status: 200, redirected: false })).not.toThrow()
  })
})
