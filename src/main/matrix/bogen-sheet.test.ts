import { describe, expect, it } from 'vitest'
import { appendBogenBadge, stripBogenArtifacts, stripInboundBogen } from './bogen-sheet'

// Builds the canonical on-the-wire sheet: `<text>\n[BOGEN]<base64-json>[/BOGEN]`.
function withSheet(text: string, envelope: Record<string, unknown>): string {
  const b64 = Buffer.from(JSON.stringify(envelope), 'utf-8').toString('base64')
  return `${text}\n[BOGEN]${b64}[/BOGEN]`
}

function withRef(text: string, envelope: Record<string, unknown>): string {
  const b64 = Buffer.from(JSON.stringify(envelope), 'utf-8').toString('base64')
  return `${text}\n[BOGEN-REF]${b64}[/BOGEN-REF]`
}

const ENVELOPE = {
  content: 'do the thing',
  signer_entity_id: 'grauer_herr',
  algorithm: 'ML-DSA-87-pure',
  signature_b64: 'AAAA',
  timestamp: '2026-06-17T00:00:00Z'
}

describe('stripBogenArtifacts', () => {
  it('strips a trailing sheet and its separator newline', () => {
    expect(stripBogenArtifacts(withSheet('do the thing', ENVELOPE))).toBe('do the thing')
  })

  it('strips a trailing provenance ref', () => {
    expect(stripBogenArtifacts(withRef('clean line', ENVELOPE))).toBe('clean line')
  })

  it('strips multiple stacked blocks (ref then sheet)', () => {
    const stacked = withSheet(withRef('hello', ENVELOPE), ENVELOPE)
    expect(stripBogenArtifacts(stacked)).toBe('hello')
  })

  it('leaves text without any sheet untouched', () => {
    expect(stripBogenArtifacts('just a message')).toBe('just a message')
  })

  it('does not collide [BOGEN] with [BOGEN-REF] under reverse search', () => {
    // A ref present but no full sheet: stripping the sheet must not consume the ref.
    const refOnly = withRef('content', ENVELOPE)
    expect(stripBogenArtifacts(refOnly)).toBe('content')
  })

  it('preserves multiline content before the sheet', () => {
    expect(stripBogenArtifacts(withSheet('line1\nline2', ENVELOPE))).toBe('line1\nline2')
  })

  it('passes non-string input through unchanged', () => {
    // The delivery path must never throw on an unexpected shape.
    expect(stripBogenArtifacts(undefined as unknown as string)).toBeUndefined()
  })
})

describe('stripInboundBogen', () => {
  it('returns clean text plus a badge derived from the signer', () => {
    const result = stripInboundBogen(withSheet('do the thing', ENVELOPE))
    expect(result.text).toBe('do the thing')
    expect(result.badge).toBe('[bogen · signed-by:grauer_herr · ML-DSA-87-pure]')
  })

  it('falls back to a provenance ref when no live sheet is present', () => {
    const result = stripInboundBogen(withRef('forwarded', ENVELOPE))
    expect(result.text).toBe('forwarded')
    expect(result.badge).toBe('[bogen · signed-by:grauer_herr · ML-DSA-87-pure]')
  })

  it('omits the algorithm from the badge when absent', () => {
    const result = stripInboundBogen(
      withSheet('hi', { signer_entity_id: 'angel', signature_b64: 'AAAA' })
    )
    expect(result.badge).toBe('[bogen · signed-by:angel]')
  })

  it('produces no badge when the sheet names no signer', () => {
    // An integrity-broken sheet must not render a misleading badge — but its noise
    // is still stripped.
    const result = stripInboundBogen(withSheet('hi', { algorithm: 'ML-DSA-87-pure' }))
    expect(result.text).toBe('hi')
    expect(result.badge).toBeNull()
  })

  it('strips an undecodable sheet but yields no badge', () => {
    const result = stripInboundBogen('hi\n[BOGEN]not valid base64 json[/BOGEN]')
    expect(result.text).toBe('hi')
    expect(result.badge).toBeNull()
  })

  it('returns the body unchanged with no badge when there is no sheet', () => {
    expect(stripInboundBogen('plain message')).toEqual({ text: 'plain message', badge: null })
  })
})

describe('appendBogenBadge', () => {
  it('appends the badge on its own line after the content', () => {
    expect(appendBogenBadge('hello', '[bogen · signed-by:x]')).toBe('hello\n[bogen · signed-by:x]')
  })

  it('returns the text unchanged when there is no badge', () => {
    expect(appendBogenBadge('hello', null)).toBe('hello')
  })

  it('returns the badge alone when the content is empty', () => {
    expect(appendBogenBadge('', '[bogen · signed-by:x]')).toBe('[bogen · signed-by:x]')
  })
})
