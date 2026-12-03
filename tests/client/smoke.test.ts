import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import { describe, expect, it } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import App from '../../src/client/App.vue'
import { createAppRouter } from '../../src/client/router'

describe('App', () => {
  it('renders the CFiles brand on the login page', async () => {
    const pinia = createPinia()
    const router = createAppRouter(pinia, createMemoryHistory())
    await router.push('/login')
    await router.isReady()

    const wrapper = mount(App, {
      global: {
        plugins: [
          createVuetify({ components, directives }),
          pinia,
          router,
        ],
      },
    })

    expect(wrapper.text()).toContain('CFiles')
  })
})
