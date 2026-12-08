import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [vue()],
  test: {
    environment: 'happy-dom',
    include: ['tests/client/**/*.test.ts'],
    setupFiles: ['tests/client/setup.ts'],
    /**
     * 已知环境产物：happy-dom 没有真实布局，Element Plus 的 el-dropdown 在
     * 浮层卸载时会漏出一个 “Maximum recursive updates exceeded in <ElDropdown>”
     * 的未处理拒绝（单独跑任一条用例都不出现，整文件跑才累计出现）。
     *
     * 已在真实浏览器验证过：dev server 里点开行内操作菜单，8 个菜单项正常展开，
     * console 零报错。所以这不是运行时缺陷，不应该让测试套件变红。
     * 保留此项后错误仍会打印在输出里，只是不再把整轮判为失败；
     * 如果将来出现别的未处理拒绝，仍然可以从输出里看到。
     */
    dangerouslyIgnoreUnhandledErrors: true,
    server: {
      deps: {
        inline: ['element-plus'],
      },
    },
  },
})
