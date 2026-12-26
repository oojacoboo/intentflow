/** What a signature is for; one made for a purpose is worthless for the others */
type Purpose = 'thread' | 'thread-name' | 'view' | 'confirmation'

/** Makes and checks what only this server can have made */
export interface Signer {
  /** The same for the same text, and impossible to guess without the secret */
  digest(purpose: Purpose, text: string): Promise<string>
  /** Signs JSON that goes through the client. The client can read it */
  seal(purpose: Purpose, claims: object): Promise<string>
  /** Undefined for anything this server did not seal for this purpose */
  open(purpose: Purpose, sealed: string): Promise<unknown>
}

const algorithm = { name: 'HMAC', hash: 'SHA-256' }
const minimumBytes = 32
const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** Without a secret, one is made up that lives as long as the process */
export function createSigner(secret?: string | Uint8Array): Signer {
  const givenBytes = typeof secret === 'string' ? encoder.encode(secret) : secret
  if (givenBytes && givenBytes.byteLength < minimumBytes) {
    throw new RangeError(`secret must be at least ${minimumBytes} bytes`)
  }
  let key: Promise<CryptoKey> | undefined
  const importedKey = () => {
    // Made on first use, because edge runtimes refuse random values while a module loads
    const bytes = givenBytes
      ? Uint8Array.from(givenBytes)
      : crypto.getRandomValues(new Uint8Array(minimumBytes))
    key ??= crypto.subtle.importKey('raw', bytes, algorithm, false, ['sign', 'verify'])
    return key
  }
  const labelled = (purpose: Purpose, text: string) =>
    encoder.encode(`intentflow.${purpose}:${text}`)

  async function digest(purpose: Purpose, text: string): Promise<string> {
    const signature = await crypto.subtle.sign('HMAC', await importedKey(), labelled(purpose, text))
    return toBase64Url(new Uint8Array(signature))
  }

  return {
    digest,
    async seal(purpose, claims) {
      const body = toBase64Url(encoder.encode(JSON.stringify(claims)))
      return `${body}.${await digest(purpose, body)}`
    },
    async open(purpose, sealed) {
      const [body, signature, ...rest] = sealed.split('.')
      if (!body || !signature || rest.length > 0) return undefined
      try {
        const isGenuine = await crypto.subtle.verify(
          'HMAC',
          await importedKey(),
          fromBase64Url(signature),
          labelled(purpose, body),
        )
        return isGenuine ? JSON.parse(decoder.decode(fromBase64Url(body))) : undefined
      } catch {
        return undefined
      }
    },
  }
}

function toBase64Url(bytes: Uint8Array): string {
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('')
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'))
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}
