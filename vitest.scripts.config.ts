import { defineConfig } from 'vitest/config'

/**
 * 脚本类测试只跑纯 Node 逻辑（spawn 子进程、解析 XML / JSON），用不到 Vue 插件
 * 和 DOM 环境，单独一份配置避免把浏览器构建链路拖进来。
 *
 * scripts/*.mjs 里用了顶层 await，交给 Vite 的 SSR transform 处理会在导入阶段
 * 报 “Invalid or unexpected token”。直接把它们交给 Node 原生 ESM 加载器即可
 * （Node 自己 import 这些文件是正常的），所以这里显式外部化。
 */
export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
    server: {
      deps: {
        external: [/scripts\/.*\.mjs$/],
      },
    },
  },
})
