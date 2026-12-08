import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import App from '../../src/client/App.vue'
import { createAppRouter } from '../../src/client/router'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('App', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ settings: {}, authenticated: false })),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renders the CFiles brand on the login page', async () => {
    const pinia = createPinia()
    const router = createAppRouter(pinia, createMemoryHistory())
    await router.push('/login')
    await router.isReady()

    const wrapper = mount(App, {
      global: { plugins: [pinia, router] },
    })

    expect(wrapper.text()).toContain('CFiles')
  })
})
