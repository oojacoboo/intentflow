import { expect, test } from 'vitest'
import { checkPages, servedFile, type SiteFiles } from './pages.ts'

const described = (address: string, description: string) => `
  <meta name="description" content="${description}">
  <meta property="og:title" content="A Title">
  <meta property="og:description" content="${description}">
  <meta property="og:url" content="https://intentflow.ing/${address}">
  <meta property="og:image" content="https://intentflow.ing/preview.png">
  <meta name="twitter:card" content="summary_large_image">
`

function site(changes: Record<string, string | undefined> = {}): SiteFiles {
  const files = {
    CNAME: 'intentflow.ing\n',
    '.nojekyll': '',
    'index.html': '<a href="/docs/">Docs</a><script src="/assets/app.js"></script>',
    'docs/index.html': '<h2 id="one">One</h2><a href="./flows#two">Flows</a>',
    'docs/flows.html': '<h2 id="two">Two</h2><a href="#two">Two</a><img src="/icon.svg">',
    '404.html': '<p>Not found</p>',
    'icon.svg': '<svg/>',
    'preview.png': '',
    'assets/app.js': '',
    ...changes,
  }
  return new Map(
    Object.entries(files).flatMap(([path, content]): [string, string][] => {
      if (content === undefined) return []
      if (!path.endsWith('.html') || path === '404.html') return [[path, content]]
      const address = path.replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '')
      return [[path, described(address, `About ${path}`) + content]]
    }),
  )
}

test('accepts a complete site', () => {
  expect(checkPages(site())).toEqual([])
})

test.each([
  [{ CNAME: undefined }, 'CNAME: has to name intentflow.ing'],
  [
    { '.nojekyll': undefined },
    '.nojekyll: is missing, so GitHub would leave out files that start with "_"',
  ],
  [{ 'assets/app.js': undefined }, 'index.html: /assets/app.js leads nowhere'],
  [{ 'docs/flows.html': undefined }, 'docs/index.html: ./flows#two leads nowhere'],
  [
    { 'docs/flows.html': '<h2 id="three">' },
    'docs/index.html: ./flows#two leads to an anchor that docs/flows.html does not have',
  ],
  [
    { 'index.html': '<a href="https://intentflow.ing/docs/old">' },
    'index.html: https://intentflow.ing/docs/old leads nowhere',
  ],
  [
    { 'assets/app.js': '"http://intentflow.ing/"' },
    'assets/app.js: contains http://intentflow.ing',
  ],
  [
    { 'index.html': 'https://oojacoboo.github.io/intentflow' },
    'index.html: contains oojacoboo.github.io',
  ],
])('finds what is wrong in %j', (changes, problem) => {
  expect(checkPages(site(changes))).toEqual([problem])
})

test('finds a page as GitHub Pages does', () => {
  const files = site()
  expect(servedFile('', files)).toBe('index.html')
  expect(servedFile('docs/flows', files)).toBe('docs/flows.html')
  expect(servedFile('docs', files)).toBe('docs/index.html')
  expect(servedFile('docs/flows/', files)).toBeUndefined()
})

test('reports a page that says nothing of itself where it is shared', () => {
  const files = site()
  files.set('docs/flows.html', '<h2 id="two">Two</h2>')
  expect(checkPages(files)).toEqual([
    'docs/flows.html: has no description',
    'docs/flows.html: has no og:title',
    'docs/flows.html: has no og:description',
    'docs/flows.html: has no og:url',
    'docs/flows.html: has no og:image',
    'docs/flows.html: has no twitter:card',
  ])
})

test('reads a description with a ">" in it', () => {
  const files = site()
  files.set(
    'docs/flows.html',
    `${described('docs/flows', '() => Promise<Response>')}<h2 id="two">Two</h2>`,
  )
  expect(checkPages(files)).toEqual([])
})

test('reports a description that a quotation mark cuts off', () => {
  const files = site()
  const html = files.get('docs/flows.html') ?? ''
  files.set(
    'docs/flows.html',
    html.replace('content="About docs/flows.html"', 'content="About "docs/flows.html""'),
  )
  expect(checkPages(files)).toEqual(['docs/flows.html: its description and og:description differ'])
})

test('reports pages with the same description', () => {
  const files = site()
  files.set(
    'docs/flows.html',
    `${described('docs/flows', 'About index.html')}<h2 id="two">Two</h2>`,
  )
  expect(checkPages(files)).toEqual(['docs/flows.html: has the description of index.html'])
})

test('reports the address of another page, and a picture that is not there', () => {
  const files = site({ 'preview.png': undefined })
  files.set('docs/flows.html', `${described('docs/', 'Flows')}<h2 id="two">Two</h2>`)
  const problems = checkPages(files)
  expect(problems).toContain('docs/flows.html: its og:url is https://intentflow.ing/docs/')
  expect(problems).toContain('docs/index.html: https://intentflow.ing/preview.png leads nowhere')
})
