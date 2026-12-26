/** The anchor GitHub gives a heading. The site uses the same ones, so a link works in both places */
export function slugOf(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
    .replaceAll(' ', '-')
}

/** Numbers the headings of one page that would get the same anchor */
export function createSlugger(): (heading: string) => string {
  const used = new Set<string>()
  return (heading) => {
    const base = slugOf(heading)
    let slug = base
    for (let count = 1; used.has(slug); count += 1) slug = `${base}-${count}`
    used.add(slug)
    return slug
  }
}
