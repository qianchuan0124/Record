import { createApp } from 'vue'
import App from './App.vue'
import 'element-plus/dist/index.css'
import ElementPlus, { ElMessage, ElNotification } from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import { setupGlobalErrorHandlers, notifyServiceUnavailable } from '@/utils/GlobalErrorHandler'
import { IpcType } from '@/models/IpcResponse'

const app = createApp(App)

// 统一异常兜底：组件渲染/生命周期、全局异常、未处理 Promise 拒绝
setupGlobalErrorHandlers(app)

app.use(ElementPlus, {
    locale: zhCn,
})

// 统一把 ElMessage 的顶部提示改为右下角通知，和全局错误/成功提示保持一致
function installBottomRightMessage() {
    const show = (type: 'success' | 'warning' | 'info' | 'error') => (options: any) => {
        const opts = typeof options === 'string' ? { message: options } : { ...(options || {}) };
        return ElNotification({
            ...opts,
            type,
            position: 'bottom-right',
            offset: 16,
            duration: typeof opts.duration === 'number' ? opts.duration : 3000,
            customClass: 'notify-message',
        });
    };
    const message = ElMessage as any;
    message.success = show('success');
    message.warning = show('warning');
    message.info = show('info');
    message.error = show('error');
    message.closeAll = () => ElNotification.closeAll();
}

installBottomRightMessage()

app.mount('#app')

// 主进程数据库打开失败时（IPC handler 可能没注册）只会推一次原因，
// 界面合并成一条可执行的错误提示，而不是每个接口各报一条
try {
  const bridge = (window as any).electron
  if (bridge && bridge.ipcRenderer) {
    bridge.ipcRenderer.on(IpcType.APP_SERVICE_ERROR, (payload: any) => {
      notifyServiceUnavailable(payload && payload.message)
    })
  }
} catch (error) {
  // 没有 preload（例如用浏览器直接打开）时忽略
}
