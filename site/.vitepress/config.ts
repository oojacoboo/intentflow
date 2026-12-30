import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig } from 'vitepress'
import { descriptionOf } from '../scripts/document.ts'
import { slugOf } from '../scripts/slug.ts'
import { codeTheme } from './code-theme.ts'
import { rewriteLinks } from './links.ts'
import { docsSidebar } from './sidebar.ts'

const repository = 'https://github.com/oojacoboo/intentflow'
const website = 'https://intentflow.ing/'
const description =
  'A framework that finds the intent a message asks for and opens its Flow: the steps that get it done, on screens of your own application that run in your page and call your API.'

export default defineConfig({
  title: 'IntentFlow',
  description,
  lang: 'en',
  // GitHub Pages serves page.html at /page
  cleanUrls: true,
  sitemap: { hostname: website },
  head: [
    ['link', { rel: 'icon', href: '/icon.svg', type: 'image/svg+xml' }],
    ['meta', { name: 'theme-color', media: '(prefers-color-scheme: light)', content: '#c8f438' }],
    ['meta', { name: 'theme-color', media: '(prefers-color-scheme: dark)', content: '#13220f' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:site_name', content: 'IntentFlow' }],
    // scripts/draw-preview-image.ts makes it
    ['meta', { property: 'og:image', content: `${website}preview.png` }],
    ['meta', { property: 'og:image:width', content: '1200' }],
    ['meta', { property: 'og:image:height', content: '630' }],
    ['meta', { property: 'og:image:alt', content: 'IntentFlow opens your app’s own screens' }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
  ],
  // A page can have a description of its own in its frontmatter
  transformPageData: ({ description: written, filePath }, { siteConfig }) => ({
    description:
      written ||
      descriptionOf(readFileSync(join(siteConfig.srcDir, filePath), 'utf8')) ||
      description,
  }),
  transformHead: ({ page, title, description: pageDescription, assets }) =>
    page === '404.md'
      ? []
      : [
          // VitePress leaves out its own, in which a quotation mark would end the text
          ['meta', { name: 'description', content: pageDescription }],
          ['meta', { property: 'og:title', content: title }],
          ['meta', { property: 'og:description', content: pageDescription }],
          ['meta', { property: 'og:url', content: addressOf(page) }],
          ['link', { rel: 'canonical', href: addressOf(page) }],
          // The large heading of the page would jump when its font arrived later
          [
            'link',
            {
              rel: 'preload',
              href: headingFontIn(assets),
              as: 'font',
              type: 'font/woff2',
              crossorigin: '',
            },
          ],
        ],

  // The documentation stays in docs/, where GitHub shows it, so the pages come from the whole repo.
  // Their imports are then looked up from the root, which is why it depends on VitePress and Vue too
  srcDir: '..',
  srcExclude: ['*.md', '!(docs|site)/**', 'site/!(index).md', 'site/*/**'],
  rewrites: (page) => page.replace(/^site\//, '').replace(/(^|\/)README\.md$/, '$1index.md'),
  outDir: './dist',
  cacheDir: './node_modules/.cache/vitepress',
  vite: { publicDir: new URL('../public', import.meta.url).pathname },

  markdown: {
    theme: codeTheme,
    anchor: { slugify: slugOf },
    config: rewriteLinks,
  },

  themeConfig: {
    logo: { light: '/mark-on-lime.svg', dark: '/mark-on-ink.svg', alt: '' },
    nav: [{ text: 'Docs', link: '/docs/', activeMatch: '^/docs/' }],
    socialLinks: [{ icon: 'github', link: repository }],
    sidebar: { '/docs/': docsSidebar(new URL('../../docs/', import.meta.url).pathname) },
    outline: { level: [2, 3], label: 'On This Page' },
    docFooter: { prev: 'Previous Page', next: 'Next Page' },
    editLink: {
      pattern: `${repository}/edit/main/:path`,
      text: 'Edit This Page on GitHub',
    },
    search: { provider: 'local' },
    footer: {
      message: `Released under the <a href="${repository}/blob/main/LICENSE">MIT License</a>`,
    },
  },
})

function addressOf(page: string): string {
  return website + page.replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '')
}

function headingFontIn(assets: string[]): string {
  const font = assets.find((asset) => asset.includes('schibsted-grotesk-latin-wght-normal'))
  if (!font) throw new Error('The build has no Latin file of Schibsted Grotesk to preload')
  return font
}
