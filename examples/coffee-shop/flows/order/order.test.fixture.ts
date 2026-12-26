import type { Order, OrderStatus } from '../../shop/order.ts'

export const orderWith = (status: OrderStatus): Order => ({
  id: '1001',
  status,
  customerFirstName: 'Alex',
  lines: [{ itemId: 'latte', name: 'Latte', size: 'large', quantity: 2, extras: [], amount: 1050 }],
  total: 1050,
  paidWith: 'Visa ending 4242',
  readyAt: '2026-05-04T08:01:30.000Z',
  pickupPlace: '12 Market Street',
})
