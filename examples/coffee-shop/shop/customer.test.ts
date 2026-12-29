import { expect, test } from 'vitest'
import { findPaymentMethod } from './customer.ts'
import { findCustomer } from './shop.ts'

const methodsOf = (customerId: string) => findCustomer(customerId)!.paymentMethods

test.each([
  ['visa-4242', 'visa-4242'],
  ['gift-card', 'gift-card'],
  ['mastercard-0002', 'mastercard-0002'],
  ['gift card', 'gift-card'],
  ['my gift card', 'gift-card'],
  ['Gift Card', 'gift-card'],
  ['visa', 'visa-4242'],
  ['VISA', 'visa-4242'],
  ['my Visa card', 'visa-4242'],
  ['mastercard', 'mastercard-0002'],
  ['4242', 'visa-4242'],
  ['the one ending in 0002', 'mastercard-0002'],
  ['Pay with the Mastercard, please!', 'mastercard-0002'],
  ['Visa (4242)', 'visa-4242'],
])('"%s" means %s', (said, id) => {
  expect(findPaymentMethod(methodsOf('alex'), said)?.id).toBe(id)
})

test.each([
  'credit card',
  'card',
  'debit',
  'PayPal',
  '',
  'the other one',
  // Part of a word or of a number is not the word
  'master',
  '42',
  // The number is of a card that they did not save
  'Visa ending 9999',
  'gift card 7',
  // Each fits one of the two
  'visa or mastercard',
  'the Visa ending in 0002',
])('"%s" means none that the customer has', (said) => {
  expect(findPaymentMethod(methodsOf('alex'), said)).toBeUndefined()
})

test('the only card there is was not meant by the number of another one', () => {
  expect(findPaymentMethod(methodsOf('sam'), 'the card ending in 4242')).toBeUndefined()
  expect(findPaymentMethod(methodsOf('sam'), 'the card ending in 1005')?.id).toBe('amex-1005')
})

test('of two cards of one brand, the number says which', () => {
  const cards = [
    { id: 'visa-4242', label: 'Visa ending 4242' },
    { id: 'visa-1881', label: 'Visa ending 1881' },
  ]
  expect(findPaymentMethod(cards, 'my Visa')).toBeUndefined()
  expect(findPaymentMethod(cards, 'my Visa ending in 1881')?.id).toBe('visa-1881')
})

test('an exact id says which one, also when its words fit another one as well', () => {
  const cards = [
    { id: 'gift-card-2', label: 'Gift Card' },
    { id: 'gift-card', label: 'Gift Card' },
  ]
  expect(findPaymentMethod(cards, 'gift-card')?.id).toBe('gift-card')
  expect(findPaymentMethod(cards, 'gift card')).toBeUndefined()
})

test('the words of the label and those of the id count, each on its own', () => {
  const methods = [
    { id: 'pm-1', label: 'Visa ending 4242' },
    { id: 'gift-card', label: 'Friendly Face Balance' },
  ]
  expect(findPaymentMethod(methods, 'my Visa')?.id).toBe('pm-1')
  expect(findPaymentMethod(methods, 'my gift card')?.id).toBe('gift-card')
})

test('a customer without a payment method means none', () => {
  expect(findPaymentMethod([], 'visa')).toBeUndefined()
})
