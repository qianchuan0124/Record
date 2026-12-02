# 常见故障排查

## 启动后每条 IPC 都报 `No handler registered for ...`（弹窗刷屏）

### 现象

开发/安装包启动后，页面读不到数据，提示里反复出现：

```text
Error occurred in handler for 'logger': No handler registered for 'logger'
Error occurred in handler for 'FETCH_CUSTOM_CATEGORY': No handler registered for 'FETCH_CUSTOM_CATEGORY'
Error occurred in handler for 'FETCH_PAYROLL_DATA': No handler registered for 'FETCH_PAYROLL_DATA'
...
```

### 根因

不是某个接口漏注册，而是**主进程里 `src/db/Database.ts` 整体没加载成功**，`databaseListen()`
一个 handler 都没注册。最常见的原因：`node_modules/sqlite3` 的原生绑定
`lib/binding/napi-v6-darwin-unknown-arm64/node_sqlite3.node` 被写成了**半截文件**
（`npm install` / `npm rebuild sqlite3` 被中断时会出现）。主进程 `require('sqlite3')` 直接
dlopen 失败：

```text
App threw an error during load
Error: dlopen(.../node_sqlite3.node, 0x0001):
  segment '__TEXT' content (fileOffset: 0x0 -> 0x1B0000) extends beyond end of file
FATAL ERROR: Error::ThrowAsJavaScriptException napi_throw
```

注意：这类主进程崩溃信息只出现在**终端 stderr**，不会写进
`~/Library/Logs/记账清单/main.log`。

### 快速定位（30 秒）

```bash
# 1) 绑定能否加载（损坏时会报 extends beyond end of file）
node -e "require('$PWD/node_modules/sqlite3/lib/binding/napi-v6-darwin-unknown-arm64/node_sqlite3.node')"

# 2) 看启动终端里 CreateWindow 之后有没有 App threw / FATAL 输出
# 3) 数据库文件本身没问题的话，PRAGMA 应该返回 ok
sqlite3 "file:$HOME/Library/Application Support/记账清单/records.db?mode=ro" "PRAGMA integrity_check;"
```

### 修复

```bash
# 方式一：重装依赖（注意：应用运行期间不要执行，会原地重写原生模块）
npm install

# 方式二：只补回绑定（版本要和 package.json 里的 sqlite3 一致，当前 5.1.6）
curl -fL -o /tmp/binding.tar.gz \
  "https://cdn.npmmirror.com/binaries/sqlite3/v5.1.6/napi-v6-darwin-unknown-arm64.tar.gz"
tar -xzf /tmp/binding.tar.gz -C node_modules/sqlite3/lib/binding/
node -e "require('$PWD/node_modules/sqlite3/lib/binding/napi-v6-darwin-unknown-arm64/node_sqlite3.node'); console.log('binding ok')"
```

正常的绑定文件约 **1.9 MB**（1,967,294 字节）；明显偏小就是没写完。

### 预防

- **应用运行期间不要执行 `npm install` / `npm rebuild`**：它会重写 sqlite3 原生模块，
  应用读到半截文件就会崩。
- 需要重装依赖时先退出应用，装完再启动；打包脚本 `scripts/dist-mac.sh` 里的
  `ensure_sqlite_binding` 只校验架构（`lipo -archs`），**不能**发现"头还在、内容截断"的坏文件。

### 界面层的兜底（2026-12-03 起）

- 主进程数据库打开失败时，会在页面加载完成后推一次 `APP_SERVICE_ERROR`，
  界面只弹**一条**「后台服务未就绪」提示（含原因和「重新加载」按钮），
  不再每个接口各报一条；
- 同一提示 60 秒内只弹一次，避免刷屏。
