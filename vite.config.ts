import { createRequire } from 'node:module'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

const require = createRequire(import.meta.url)
// jsmediatags 的 package.json 指向不存在的 dist/jsmediatags.js；
// 实际只发布了压缩后的浏览器 UMD 包，这里显式指向它。
const jsmediatagsBrowser = require.resolve(
  'jsmediatags/dist/jsmediatags.min.js',
)

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      jsmediatags: jsmediatagsBrowser,
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    commonjsOptions: {
      // subsrt 通过 `require('./format/' + name + '.js')` 动态加载字幕解析器，
      // @rollup/plugin-commonjs 默认不会处理这种动态 require。显式列出这些
      // 模块，让打包结果包含一个可在浏览器里运行的动态部分。
      dynamicRequireTargets: ['node_modules/subsrt/lib/format/*.js'],
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: false,
      },
    },
  },
})
