import type { Aside, AsideStorage } from './answers.ts'

const key = 'coffee-shop.asides'

/** Keeps the asides of this tab, as the client keeps its conversation */
export const openAsides = (): AsideStorage => ({
  initial: JSON.parse(sessionStorage.getItem(key) ?? '[]') as Aside[],
  keep: (asides) => sessionStorage.setItem(key, JSON.stringify(asides)),
})
