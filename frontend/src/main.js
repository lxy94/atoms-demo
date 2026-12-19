import { createApp } from 'vue'
import ElAlert from 'element-plus/es/components/alert/index.mjs'
import ElAvatar from 'element-plus/es/components/avatar/index.mjs'
import ElButton from 'element-plus/es/components/button/index.mjs'
import ElCheckbox from 'element-plus/es/components/checkbox/index.mjs'
import ElDrawer from 'element-plus/es/components/drawer/index.mjs'
import ElIcon from 'element-plus/es/components/icon/index.mjs'
import ElInput from 'element-plus/es/components/input/index.mjs'
import ElTag from 'element-plus/es/components/tag/index.mjs'
import 'element-plus/dist/index.css'
import './style.css'
import App from './App.vue'

const app = createApp(App)
for (const component of [ElAlert, ElAvatar, ElButton, ElCheckbox, ElDrawer, ElIcon, ElInput, ElTag]) app.component(component.name, component)
app.mount('#app')
