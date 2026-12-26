import { expect, test } from 'vitest'
import { createSigner } from './signer.ts'

const secret = 'a secret of at least thirty-two bytes'

test('opens what was sealed with the same secret for the same purpose, and nothing else', async () => {
  const signer = createSigner(secret)
  const sealed = await signer.seal('view', { userId: 'é1' })
  expect(await createSigner(secret).open('view', sealed)).toEqual({ userId: 'é1' })

  expect(await signer.open('confirmation', sealed)).toBeUndefined()
  expect(await createSigner(`another ${secret}`).open('view', sealed)).toBeUndefined()
  expect(await createSigner().open('view', sealed)).toBeUndefined()
  const [body, signature] = sealed.split('.')
  const forgedBody = btoa(JSON.stringify({ userId: 'e2' })).replaceAll('=', '')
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

test('refuses a short secret', () => {
  expect(() => createSigner('short')).toThrow('at least 32 bytes')
  expect(() => createSigner(new Uint8Array(31))).toThrow(RangeError)
})
