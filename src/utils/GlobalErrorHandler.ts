import type { App } from "vue";
import { h } from "vue";
import { ElNotification } from "element-plus";

// 同一错误在这段时间内只提示一次，避免连续刷屏
const DEDUPE_WINDOW = 8000;
// 同一成功提示在短时间内只弹一次，避免同一次操作重复提示
const SUCCESS_DEDUPE_WINDOW = 600;
// 「后台服务未就绪」这类基础故障窗口更长：一次主进程故障会连带几十个接口报错
const SERVICE_DEDUPE_WINDOW = 60000;

let lastSuccessTitle = "";
let lastSuccessAt = 0;

// 用 Map 而不是单个槽位：多个接口连续报错时（logger 与 FETCH_* 交替出现）也压得住
const recentNotifications = new Map<string, number>();

function shouldNotify(signature: string, windowMs: number): boolean {
  const now = Date.now();
  const last = recentNotifications.get(signature) || 0;
  if (now - last < windowMs) {
    recentNotifications.set(signature, now);
    return false;
  }
  recentNotifications.set(signature, now);
  if (recentNotifications.size > 50) {
    for (const [key, at] of recentNotifications) {
      if (now - at > windowMs) {
        recentNotifications.delete(key);
      }
    }
  }
  return true;
}

// 主进程没注册 IPC（或已崩溃）时的报错：一次故障会让每个调用各报一条，合并成一条提示
function isServiceUnavailable(message: string): boolean {
  return message.includes("No handler registered for")
    || message.includes("Error invoking remote method")
    || message.includes("Cannot read properties of undefined (reading 'invoke')");
}

function messageOf(error: unknown): string {
  if (error instanceof Error) {
    return error.message || "未知错误";
  }
  if (typeof error === "string") {
    return error;
  }
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function notify(title: string, error: unknown, source: string) {
  const message = messageOf(error);

  // 完整错误始终输出到控制台，便于排查，避免兜底把真实错误吞掉
  console.error(`[GlobalError][${source}]`, error);

  if (isServiceUnavailable(message)) {
    notifyServiceUnavailable(message);
    return;
  }

  const signature = `${title}|${message}`.slice(0, 200);
  if (!shouldNotify(signature, DEDUPE_WINDOW)) {
    return;
  }

  try {
    ElNotification({
      title,
      type: "error",
      position: "bottom-right",
      duration: 9000,
      showClose: true,
      message: h("div", { style: "line-height: 1.6;" }, [
        h("div", { style: "word-break: break-word;" }, message),
        h(
          "div",
          { style: "margin-top: 6px; font-size: 12px; color: #8a90a2;" },
          "完整错误已输出到控制台，可查看堆栈定位问题。"
        ),
        h(
          "button",
          {
            type: "button",
            style:
              "margin-top: 10px; padding: 2px 10px; border: 1px solid #cfc9f1; border-radius: 6px; background: #f3f0fd; color: #6c5dd3; font-size: 12px; cursor: pointer;",
            onClick: () => window.location.reload(),
          },
          "重新加载"
        ),
      ]),
    });
  } catch (notifyError) {
    // 提示组件自身异常时只记录，不再递归提示
    console.error("[GlobalError][notify]", notifyError);
  }
}

/**
 * 后台服务未就绪（主进程 IPC 未注册 / 数据库驱动加载失败）：
 * 合并成一条常驻提示，给出可执行的排查指引，避免几十条报错刷屏。
 */
export function notifyServiceUnavailable(detail?: string) {
  if (!shouldNotify("service-unavailable", SERVICE_DEDUPE_WINDOW)) {
    return;
  }
  try {
    ElNotification({
      title: "后台服务未就绪",
      type: "error",
      position: "bottom-right",
      duration: 0,
      showClose: true,
      message: h("div", { style: "line-height: 1.6;" }, [
        h(
          "div",
          { style: "word-break: break-word;" },
          "应用的后台进程没有注册好接口，页面暂时读不到数据。常见原因是数据库驱动（sqlite3 原生模块）加载失败。"
        ),
        detail
          ? h(
              "div",
              { style: "margin-top: 6px; font-size: 12px; color: #8a90a2; word-break: break-word;" },
              detail.slice(0, 300)
            )
          : null,
        h(
          "div",
          { style: "margin-top: 6px; font-size: 12px; color: #8a90a2;" },
          "可以先点「重新加载」；仍然不行请重启应用，并查看日志里是否有 App threw an error during load 或 segment '__TEXT' 相关报错。"
        ),
        h(
          "button",
          {
            type: "button",
            style:
              "margin-top: 10px; padding: 2px 10px; border: 1px solid #cfc9f1; border-radius: 6px; background: #f3f0fd; color: #6c5dd3; font-size: 12px; cursor: pointer;",
            onClick: () => window.location.reload(),
          },
          "重新加载"
        ),
      ]),
    });
  } catch (notifyError) {
    console.error("[GlobalError][notify-service]", notifyError);
  }
}

/**
 * 操作成功提示：与异常提示同一位置与形态，用成功语义色区分
 * 同一条成功提示在短时间内只弹一次，避免同一次操作重复提示
 */
export function notifySuccess(title: string) {
  const now = Date.now();
  if (title === lastSuccessTitle && now - lastSuccessAt < SUCCESS_DEDUPE_WINDOW) {
    lastSuccessAt = now;
    return;
  }
  lastSuccessTitle = title;
  lastSuccessAt = now;

  try {
    ElNotification({
      title,
      type: "success",
      position: "bottom-right",
      duration: 3000,
      showClose: true,
      customClass: "notify-success",
    });
  } catch (notifyError) {
    console.error("[Notify][success]", notifyError);
  }
}

/**
 * 统一兜底：组件渲染/生命周期、未捕获全局异常、未处理的 Promise 拒绝
 * 只在应用入口安装一次，页面其余部分保持可用
 */
export function setupGlobalErrorHandlers(app: App) {
  app.config.errorHandler = (error, instance, info) => {
    notify("页面组件异常", error, `vue:${info}`);
    // 组件实例一并输出，方便定位具体组件
    if (instance) {
      console.error("[GlobalError][instance]", instance);
    }
  };

  window.addEventListener("error", (event) => {
    // 静态资源加载失败等非运行时错误不在此处理
    if (event.target && event.target !== window) {
      return;
    }
    notify("运行时异常", event.error ?? event.message, "window.error");
  });

  window.addEventListener("unhandledrejection", (event) => {
    notify("未处理的异步异常", event.reason, "unhandledrejection");
  });
}
