import { createApp } from 'vue';
import App from './App.vue';

if (window.darkroomWindow?.usesInsetTitleBar) {
  document.documentElement.classList.add('mac-window');
}

createApp(App).mount('#app');
