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

---

## 安装、构建与图标（历史记录）

## 注意事项

### windows 下安装及打包

windows 下安装依赖基本不会有什么问题，只要注意 sqlite3 版本是 5.1.6 就行，如果是 5.1.7 会和 electron 有冲突，产生一系列的问题，降级就解决了。其他的基本都是一些依赖下载问题，可以尝试切换不同的镜像:

如阿里镜像

```bash
npm config set registry https://registry.npmmirror.com
```

其他诸如华为、腾讯等镜像网上一搜就可以找到。

### mac 下安装以及打包

> Error: error:0308010C:digital envelope routines::unsupported

打包时插件内部的 webpack 4 会用 md4 做哈希，Node 18（OpenSSL 3）下需要开启 legacy provider。
`npm run dist:mac` 会自动设置
`NODE_OPTIONS=--openssl-legacy-provider`；开发模式 `npm run electron:serve` 不需要，
也**不能**设置——Electron 13 内置的 Node 14 不认识这个参数，会让主进程直接退出。
只有直接调用 `npx vue-cli-service electron:build`（不推荐，见下面的 Python 说明）时才需要自己 export：

```bash
export NODE_OPTIONS=--openssl-legacy-provider
```

> build 的时候 electron 下载失败

**修复方案:**

```bash
https://www.cnblogs.com/xiaoniuzai/p/12356208.html
```

> Error: Exit code: ENOENT. spawn /usr/bin/python ENOENT

electron-builder 22 生成 dmg 时会直接调用 `/usr/bin/python` 跑内置的 dmgbuild，
而 macOS 12.3 起系统不再自带 Python 2，所以直接用 electron-builder 打 dmg 就会报这个错。
项目的 `npm run dist:mac` 不使用它的 dmg 目标：先只产 .app，再用项目自己的 Python 3 流程生成 dmg。
不需要安装 Python 2.7，也不需要降级 / 升级 electron-builder。

> pod install 很慢 或者直接卡主

**修复方案:**

目录下创建 .npmrc 文件，写入
electro_mirror=“https://npm.taobao.org/mirrors/electron/”

还是卡主，可以尝试:

rm -rf node_modules

npm cache clean --force

npm config set registry https://mirrors.huaweicloud.com/repository/npm/

如果提示写入、stat 等权限问题:

npm install --unsafe-perm=true --allow-root

> Error: Command failed: codesign --sign

**修复方案:**

```bash
xattr -cr .
```

> 打出来的包不能用，提示 is not a valid win32 application ....

**修复方案:**

删除 node_modules

重新 npm install

> M1 使用 pyenv 安装 python 2.7.18 提示 ImportError: No module named readline

修复方案:

arch -arm64 brew install readline

arch -arm64 brew install openssl

CPPFLAGS="-I$(brew --prefix zlib)/include" arch -arm64 pyenv install -v 2.7.18

> Error: EACCES: permission denied, stat

**修复方案：**

```bash
npm install --unsafe-perm=true --allow-root
```

> electron-log 提示 Module parse failed: Unexpected token (11:10)
>
> You may need an appropriate loader to handle this file type, currently no loaders are configured to process this file.

**修复方案:**

降版本

```bash
npm install electron-log@~4.4.8
```

> Can't resolve 'path' in '/Users/XXXXX/Documents/workspace/XXX/node_modules/electron'
>
> webpack < 5 used to include polyfills for node.js core modules by default.

原因是 electron 等 node api 不能在渲染线程中使用

网上有推荐:

nodeIntegration: true

但是不建议这么做，electron 等 api 应该放在主线程内使用，渲染线程不能直接引入 ipcRender

**修复方案:**

再定义一个 global.d.ts

```javascript
export { };

declare global {
    interface Window {
        electron: {
            ipcRenderer: {
                send: (channel: string, data: any) => void;
                on: (channel: string, func: (...args: any[]) => void) => void;
                once: (channel: string, func: (...args: any[]) => void) => void;
                invoke: (channel: string, ...args: any[]) => Promise<any>;
            };
        };
    }
}
```

然后直接使用

```javascript
window.electron.ipcRenderer.on("xxxxx");
window.electron.ipcRenderer.invoke("xxxxx");
```





## 图标的设置方法



**建议使用electron-icon-builder里面的方法**

````json
electron-icon-builder --input=./public/favicon.png --output=build --flatten
````



### Mac

mac需要生成对应的icns文件

可以在mac电脑下执行以下命令:

````sh
mkdir -p icon.iconset

sips -z 16 16     ./favicon.png --out icon.iconset/icon_16x16.png
sips -z 32 32     ./favicon.png --out icon.iconset/icon_32x32.png
sips -z 128 128   ./favicon.png --out icon.iconset/icon_128x128.png
sips -z 256 256   ./favicon.png --out icon.iconset/icon_256x256.png
cp ./favicon.png icon.iconset/icon_256x256.png

iconutil -c icns icon.iconset
````

favicon.png 是需要准备的icon原图，尺寸为256 * 256

可能会遇见的问题:

>  Mac 下安装时顶部和底部(以及安装后的列表模式下图标)的小图标花了

原因： 没有设置对应的 extendInfo

在 vue.config.js 文件的 pluginOptions 的 electronBuilder 参数下加入以下内容

````bash
mac: {
icon: "./build/icons/icon.icns",
extendInfo: {
  CFBundleIconFile: "icon.icns",
  },
}
````





### Windows

mac需要生成对应的ico文件

可能遇见的问题:

> 左上角的图标显示不出来

左上角的图标在createWindow中设置，检查icon对应的路径是否正确，一般将ico文件放置在根目录下的public文件夹下，对应的路径写法是:

```ts
icon: path.join(app.getAppPath(), 'public/favicon.ico'),
```



## Windows 打包

```powershell
npm run dist:win
```

产物：`dist_electron\Record-<版本>-x64.exe`（以及同名 `.blockmap` 和 `latest.yml`）。
`scripts/electron-build.js` 会自动注入 `NODE_OPTIONS=--openssl-legacy-provider` 和
`CSC_IDENTITY_AUTO_DISCOVERY=false`，不需要手动 `set`。

### DSH 工作区里的 Low 完整性标签

用 DeepSeek Harness 的 workspace-write 模式打开过本目录后，DSH 会在目录根写入一个可继承的
Low 完整性标签，整个目录树都会继承，包括 `node_modules\7zip-bin\win\x64\7za.exe` 和
`node_modules\app-builder-bin\win\x64\app-builder.exe`。Windows 按 exe 镜像上的标签决定进程
完整性，于是这些构建工具都成了 Low 进程，表现为：

- `Error: Exit code: 2. Command failed: ...\dist_electron\Record-x.x.x-x64.exe` ——
  electron-builder 生成卸载器时运行的 NSIS 临时安装器起不来；
- 7z 归档时报 `System ERROR: 未指定的错误`；
- 把输出目录换到工作区外也不行：Low 进程写不了 `%LOCALAPPDATA%` 这类 Medium 目录。
- 运行时同理：从工作区启动的应用（`win-unpacked\记账清单.exe` 或开发模式的
  `node_modules\electron\dist\electron.exe`）是 Low 进程，写不了
  `%APPDATA%\记账清单\logs\main.log`，报 `EPERM: operation not permitted`；这个异常若发生在
  sqlite3 的原生回调里，会变成 `FATAL ERROR: Error::ThrowAsJavaScriptException napi_throw`
  直接把进程打挂。`src/utils/Log.ts` 已在启动时探测日志可写性、不可写就禁用文件日志，
  但根治仍是把 exe 标回 Medium。

先修标签再打包/启动（普通终端即可，不需要管理员）：

```powershell
npm run fix:win-integrity
npm run dist:win
```

开发模式 `npm run electron:serve` 前也要跑一次 `fix:win-integrity`，否则 `electron.exe` 仍是 Low。

`fix:win-integrity` 只把 `dist_electron` 整棵树、`7za.exe`、`app-builder.exe` 和开发模式用的
`node_modules\electron\dist\electron.exe` 标成 Medium，不动源码；重新 `npm install` 之后需要再跑一次。
想一次性恢复整棵树可以用：

```powershell
icacls "<工程目录>" /setintegritylevel "(OI)(CI)Medium" /T /C
```

## iCloud 云端同步

设置页的数据处理中新增「iCloud 同步」，用于把账本备份到 iCloud 云盘，换设备或重装后可从云端恢复。同步完全手动触发，不会自动上传或覆盖数据。

- 应用不接入任何云服务 SDK，也不需要在应用内登录：系统登录 iCloud 云盘（macOS 上位于 `~/Library/Mobile Documents/com~apple~CloudDocs`，Windows 为 iCloudDrive）后，同步目录就是一个普通文件夹。
- 点击「同步」后会弹出「选择要同步到的版本」：选择「本机当前数据」即把本机备份成一份新的云端版本；选择列表中的任一云端备份即用该版本覆盖本机数据（覆盖前自动备份本机数据库，并可一并恢复自定义分类）。
- 备份写入 `iCloud 云盘/记账清单/`，文件名形如 `record_20261116_173800_ab12.db`，同时附一份自定义分类副本；`latest.json` 记录最新一份备份。
- 正在使用的数据库不会直接放进同步目录，每次都写入一份 SQLite 一致性快照，避免多设备并发写和 iCloud 异步上传导致数据库损坏。
- 每台设备默认保留最近 3 份快照，本机恢复前的数据库备份保留在 `userData/backups/` 中最近 5 份。
- 未检测到 iCloud 云盘时，可点击「更改目录」手动选择 OneDrive、Dropbox 或其他同步目录。

## 更新

### 2026.11.14 - v0.0.4

**启动与稳定性**

1. 重复打开应用只保留一个窗口，并自动切回已打开的窗口
2. 去掉默认的系统菜单栏，界面更干净
3. 连续点击创建不会重复记账，提交失败后可以正常重试
4. 分析页切换、窗口缩放、年度视图切换不再出现空白或报错

**界面与交互**

5. 顶栏、侧边栏和各页面重新排布，间距与对齐更统一
6. 窗口尺寸变化时布局自适应，滚动条样式统一
7. 新建账单输入区更宽敞，创建按钮更醒目
8. 账单列表的列对齐和字号层次更清晰
9. 筛选条件、月份切换和收支总计展示更清楚
10. 分析页详情改为右侧滑出面板，点击记录查看，点空白处收起
11. 设置页的导入导出与分类管理操作更顺手
12. 鼠标点击输入框只保留柔和的紫色外框反馈，键盘操作仍有清晰的焦点提示

**错误处理与提示**

13. 页面出错时不再整页被错误页覆盖，改为右下角统一提示，可一键重新加载
14. 同类错误不会连续弹出，完整错误信息保留在控制台
15. 新建、更新、删除账单成功后统一弹出绿色成功提示

**其它**

16. 更新品牌配色与图标细节

### 2025.8.2 - v0.0.3

1. 修复添加分类之后统计数据不正确的问题
2. 修复时间线显示不出来的问题
3. 年度分析添加一个总览，查看当年的所有分类花费的数目
