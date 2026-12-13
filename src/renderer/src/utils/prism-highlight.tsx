import type { ReactNode } from 'react'
import Prism from 'prismjs'

import 'prismjs/components/prism-typescript'
import 'prismjs/components/prism-jsx'
import 'prismjs/components/prism-tsx'
import 'prismjs/components/prism-python'
import 'prismjs/components/prism-java'
import 'prismjs/components/prism-c'
import 'prismjs/components/prism-cpp'
import 'prismjs/components/prism-json'
import 'prismjs/components/prism-yaml'
import 'prismjs/components/prism-toml'
import 'prismjs/components/prism-ini'
import 'prismjs/components/prism-bash'
import 'prismjs/components/prism-sql'
import 'prismjs/components/prism-markdown'

const PRISM_LANGUAGE_ALIASES: Record<string, string> = {
  js: 'javascript',
  ts: 'typescript',
  py: 'python',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  html: 'markup',
  htm: 'markup',
  xml: 'markup',
  svg: 'markup',
  md: 'markdown',
  markdown: 'markdown',
  yml: 'yaml',
  jsonl: 'json',
  cplusplus: 'cpp'
}

/**
 * Recursively converts Prism tokens into a pure React virtual DOM tree of <span> elements.
 * Zero dangerouslySetInnerHTML usage (XSS-safe for untrusted imported documents).
 */
export function renderPrismTokens(tokens: (string | Prism.Token)[], keyPrefix = 't'): ReactNode[] {
  return tokens.map((token, index) => {
    const key = `${keyPrefix}-${index}`
    if (typeof token === 'string') {
      return token
    }

    const content = Array.isArray(token.content)
      ? renderPrismTokens(token.content, key)
      : typeof token.content === 'object' && token.content !== null
        ? renderPrismTokens([token.content as Prism.Token], key)
        : String(token.content)

    return (
      <span key={key} className={`token ${token.type}`}>
        {content}
      </span>
    )
  })
}

export function resolvePrismLanguage(language?: string | null): string {
  const normalized = (language ?? '').trim().toLowerCase()
  if (!normalized) return ''
  return PRISM_LANGUAGE_ALIASES[normalized] || normalized
}

export function highlightCodeSafely(code: string, language?: string | null): ReactNode {
  const canonical = resolvePrismLanguage(language)
  if (!canonical) return code
  const grammar = Prism.languages[canonical]
  if (!grammar) return code
  try {
    const tokens = Prism.tokenize(code, grammar)
    return renderPrismTokens(tokens, `prism-${canonical}`)
  } catch {
    return code
  }
}
