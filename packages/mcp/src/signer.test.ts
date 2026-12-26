import { expect, test } from 'vitest'
import { createSigner } from './signer.ts'

const secret = 'a secret of at least thirty-two bytes'

test('opens what was sealed with the same secret for the same purpose, and nothing else', async () => {
  const signer = createSigner(secret)
  const sealed = await signer.seal('view', { instanceId: 'é1' })
  expect(await createSigner(secret).open('view', sealed)).toEqual({ instanceId: 'é1' })

  expect(await signer.open('confirmation', sealed)).toBeUndefined()
  expect(await createSigner(`another ${secret}`).open('view', sealed)).toBeUndefined()
  expect(await createSigner().open('view', sealed)).toBeUndefined()
  const [body, signature] = sealed.split('.')
  const forgedBody = btoa(JSON.stringify({ instanceId: 'e2' })).replaceAll('=', '')
  for (const forged of [
    '',
    body,
    `${body}.`,
    `${body}.%%%`,
    `${forgedBody}.${signature}`,
    `${sealed}.x`,
  ]) {
    expect(await signer.open('view', forged ?? '')).toBeUndefined()
  }
})

test('a digest needs the secret', async () => {
  const digest = await createSigner(secret).digest('thread', 'ada')
  expect(digest).toMatch(/^[\w-]{43}$/)
  expect(await createSigner(secret).digest('thread', 'ada')).toBe(digest)
  expect(await createSigner(secret).digest('thread', 'grace')).not.toBe(digest)
  expect(await createSigner().digest('thread', 'ada')).not.toBe(digest)
})

test('refuses a short secret', () => {
  expect(() => createSigner('short')).toThrow('at least 32 bytes')
  expect(() => createSigner(new Uint8Array(31))).toThrow(RangeError)
})
