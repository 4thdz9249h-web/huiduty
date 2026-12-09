# 安卓独立版

App 自带一个只监听 `127.0.0.1` 的本地服务，WebView 加载 `http://127.0.0.1:随机端口/`，页面里的 `/api/*` 由它转发到 DeepSeek。

**手机上不需要连电脑、不需要公网、不需要任何账号**，装个 APK 就能用。

```
app/src/main/java/app/xuliao/
├─ MainActivity.kt    WebView + 文件选择器 + 下载桥
└─ LocalServer.kt     极简 HTTP 服务：静态资源 + /api 代理（含流式）
app/src/main/assets/www/   网页本体（由 tools/sync-android-assets.ps1 同步进来）
```

## 它是怎么绕开跨域的

浏览器不允许网页直接请求 `api.deepseek.com`（没有 CORS 头）。所以：

```
WebView 页面  →  http://127.0.0.1:PORT/          （同源，不跨域）
              →  http://127.0.0.1:PORT/api/...   （同源）
                        ↓
                   LocalServer 用 HttpsURLConnection 转发，SSE 边收边写回去
```

端口每次启动随机（bind 0），只绑定回环地址，其他设备连不到。

---

# 编译出 APK

## 推荐：GitHub Actions（本地零安装）

仓库根目录放本目录的**内容**（`app/`、`build.gradle.kts`、`settings.gradle.kts`、`gradle.properties`、`gradle/`），再加 `.github/workflows/build-apk.yml`（内容见本目录 `build-apk.yml`）。

推上去自动编译，产物在 Actions 页面的 **Artifacts → xuliao-debug-apk**。

**改了代码怎么更新**：把 `app` 整个文件夹重新拖到 GitHub 上传页（会合并进已有的 `app/`），Commit 后自动重新编译。

## 备选：本机编译

不用装 Android Studio，只需 JDK 17 + Android SDK cmdline-tools + Gradle：

```powershell
$env:JAVA_HOME = 'D:\jdk17'
$env:ANDROID_HOME = 'D:\android-sdk'
$env:Path = "$env:JAVA_HOME\bin;D:\android-sdk\cmdline-tools\latest\bin;D:\gradle-8.7\bin;$env:Path"

sdkmanager --licenses
sdkmanager "platform-tools" "platforms;android-34" "build-tools;34.0.0"

cd F:\food\android
gradle assembleDebug
```

产物：`app\build\outputs\apk\debug\app-debug.apk`

依赖下载慢就把 `settings.gradle.kts` 里注释掉的阿里云镜像打开。

## 改完网页记得同步

网页代码改了之后先跑一次：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\sync-android-assets.ps1
```

它把 `index.html` / `assets/` / `src/` 复制到 `app/src/main/assets/www/`，否则 APK 里还是旧界面。

---

## App 里的行为

| 场景 | 处理 |
| --- | --- |
| 导入 DeepSeek 导出包 | 系统文件选择器（`onShowFileChooser`） |
| 选图片 / 拍照 | 同上，`accept="image/*"` |
| 导出 `.md` / 备份 `.json` | 通过 JS 桥写进系统「下载」目录，顶部提示 |
| 点图片看大图 | 页面内 lightbox，不跳新窗口 |
| 聊天里的外链 | 用系统浏览器打开 |
| 返回键 | 先回退网页历史，没有历史才退出 |

## 已知限制

- 首次真机运行，文件选择器 / 下载 / 流式输出可能需要微调，报错请贴 `logcat`；
- App 数据存在 WebView 本地存储里，卸载即清空，**记得定期备份**；
- 图片和对话都存本地，久了会占空间；
- 支持安卓 7.0（API 24）以上。
