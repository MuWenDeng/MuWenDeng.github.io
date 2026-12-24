import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: ['src/app.js'],
  bundle: true,
  minify: true,
  write: false,
  outfile: 'offline.js',
  target: ['chrome105'],
  alias: { vue: 'vue/dist/vue.esm-browser.prod.js' },
  legalComments: 'inline',
})
const [template, css, favicon] = await Promise.all([
  readFile('src/index.html', 'utf8'),
  readFile('src/style.css', 'utf8'),
  readFile('src/favicon.png'),
])
await mkdir('dist', { recursive: true })
await writeFile(
  'dist/商品图片匹配助手.html',
  template
    .replace('<!-- FAVICON -->', () => 'data:image/png;base64,' + favicon.toString('base64'))
    .replace('<!-- STYLES -->', () => '<style>' + css + '</style>')
    .replace('<!-- APP -->', () => '<script>' + outputFiles[0].text.replace(/<\/script/gi, '<\\/script') + '</script>'),
)
