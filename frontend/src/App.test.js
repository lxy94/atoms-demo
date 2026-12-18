import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ElAlert from 'element-plus/es/components/alert/index.mjs'
import ElAvatar from 'element-plus/es/components/avatar/index.mjs'
import ElButton from 'element-plus/es/components/button/index.mjs'
import ElCheckbox from 'element-plus/es/components/checkbox/index.mjs'
import ElIcon from 'element-plus/es/components/icon/index.mjs'
import ElInput from 'element-plus/es/components/input/index.mjs'
import ElTag from 'element-plus/es/components/tag/index.mjs'
import App from './App.vue'

const ui = { install(app) { for (const c of [ElAlert, ElAvatar, ElButton, ElCheckbox, ElIcon, ElInput, ElTag]) app.component(c.name, c) } }

describe('Atoms Demo workspace shell', () => {
  it('presents a no-login builder workspace', () => {
    const wrapper = mount(App, { global: { plugins: [ui] } })
    expect(wrapper.text()).toContain('atoms.')
    expect(wrapper.text()).toMatch(/无需注册|免登录/)
    expect(wrapper.find('[data-testid="prompt-input"]').exists()).toBe(true)
  })

  it('includes prompt, preview, and usage landmarks', () => {
    const wrapper = mount(App, { global: { plugins: [ui] } })
    expect(wrapper.find('[data-testid="builder-workspace"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="preview-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="quota-indicator"]').exists()).toBe(true)
    expect(wrapper.find('iframe').attributes('sandbox')).toBe('allow-scripts')
    expect(wrapper.find('iframe').attributes('srcdoc')).toContain("connect-src 'none'")
  })
})
