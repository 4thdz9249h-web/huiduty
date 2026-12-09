# 安卓工程（第一步：环境自检）

这是**最小可编译工程**：打开后只有一个页面，显示「构建成功 ✓」和 WebView / Android 版本，用来确认工具链能出 APK。

> 这一步**不连 DeepSeek**，也不依赖电脑上的服务。验完环境，再来做把本地服务搬进 App 的第二步。

---

# 路线 A：GitHub 云端编译（推荐，本地什么都不用装）

不用 JDK、不用 SDK、不用 Gradle、不用 Android Studio。上传完等 3～5 分钟，直接下 APK。

1. 打开 <https://github.com/new>，建一个仓库，**选 Public**（公开仓库的 Actions 完全免费），Create。
2. 进入仓库 → **Add file → Upload files** → 把 `android/` **里面的内容**（`app/`、`build.gradle.kts`、`settings.gradle.kts`、`gradle.properties`、`gradle/`）拖进去 → Commit。
   - ⚠️ 不要把 `android` 这个文件夹本身拖进去，否则仓库根目录多一层，编译会找不到工程。
3. 仓库页面 → **Add file → Create new file** → 文件名输入框里填：

   ```
   .github/workflows/build-apk.yml
   ```

   （输入 `/` 会自动建目录）→ 把本目录 `build-apk.yml` 的内容粘进去 → Commit。
4. 点仓库顶部 **Actions** → 等 `Build APK` 跑完（约 3～5 分钟，绿色勾）。
5. 点进那次运行 → 底部 **Artifacts** → 下载 `xuliao-debug-apk` → 解压得到 `app-debug.apk`。
6. 传到手机安装（需要允许「未知来源」）。
   - 微信/QQ 传文件再安装通常最省事；或用数据线拷到手机。

> 第一次跑如果报 `actions/upload-artifact` 版本过旧，把 workflow 里的 `@v4` 改成页面提示的新版本号再 Commit 即可。

---

# 路线 B：本机编译（只要 500 MB 左右，不用 Android Studio）

Android Studio 装完要 8～10 GB，其实编译只需要三样东西：

| 组件 | 大小 | 国内下载 |
| --- | --- | --- |
| **JDK 17** | 约 190 MB | 清华镜像 <https://mirrors.tuna.tsinghua.edu.cn/Adoptium/> · 备选 华为云 <https://mirrors.huaweicloud.com/openjdk/> |
| **Android 命令行工具**（含 sdkmanager） | 约 150 MB | Google 官方 `commandlinetools-win-*.zip`；慢的话用 <https://www.androiddevtools.cn/> 里收集的镜像站 |
| **Gradle 8.7** | 约 130 MB | 腾讯云 <https://mirrors.cloud.tencent.com/gradle/> 找 `gradle-8.7-bin.zip` |

装好后（以 JDK 解压到 `D:\jdk17`、Android SDK 解压到 `D:\android-sdk` 为例）：

```powershell
$env:JAVA_HOME = 'D:\jdk17'
$env:ANDROID_HOME = 'D:\android-sdk'
$env:Path = "$env:JAVA_HOME\bin;D:\android-sdk\cmdline-tools\latest\bin;D:\gradle-8.7\bin;$env:Path"

# 1. 装 SDK 组件（国内慢就配代理）
sdkmanager "platform-tools" "platforms;android-34" "build-tools;34.0.0"
yes | sdkmanager --licenses     # PowerShell 里用：'y' * 30 | sdkmanager --licenses

# 2. 编译
cd F:\food\android
gradle assembleDebug
```

产物在 `app\build\outputs\apk\debug\app-debug.apk`。

**依赖下载慢**：把 `settings.gradle.kts` 里注释掉的三行阿里云镜像打开（已在文件里写好，取消注释即可），比直连 `google()` 快很多。

---

# 路线 C：Android Studio（不推荐，除非你想改代码）

下载地址 <https://developer.android.com/studio>，官方源在国内经常很慢，镜像站可以试 <https://www.androiddevtools.cn/>。
装完 8～10 GB，对「只编译一次」来说不划算。

打开方式：`File → Open` 选 `android` 目录 → 等 Sync → 绿色 ▶。

如果 Sync 报 `Could not find or load main class org.gradle.wrapper.GradleWrapperMain`：工程里缺 `gradle-wrapper.jar`（我这边下载 GitHub 被重置，塞不进去）。这时用路线 A 或 B 更省事；非要走 Studio，就新建一个 Empty Views Activity 工程（包名 `app.xuliao`、Kotlin、API 24），让它生成 wrapper，再按下面的清单覆盖。

### 覆盖清单（仅路线 C 需要）

| 来源 | 目标 |
| --- | --- |
| `app/src/main/java/app/xuliao/MainActivity.kt` | 同路径，覆盖 |
| `app/src/main/res/layout/activity_main.xml` | 同路径，覆盖 |
| `app/src/main/assets/www/index.html` | 新建 `assets/www/` 后放入 |
| `app/src/main/res/values/strings.xml` | 覆盖（`app_name` 改成「续聊」） |
| `app/src/main/res/values/themes.xml` | 覆盖（主题名 `Theme.Xuliao`） |
| `app/src/main/res/mipmap-*/ic_launcher.png` | 五个密度目录，覆盖 |
| `app/src/main/AndroidManifest.xml` | 参考它改 `icon` / `label` / `theme` / `usesCleartextTraffic` / activity 名 |
| `app/build.gradle.kts` | 加上依赖 `androidx.webkit:webkit:1.11.0` |

---

## 排错

| 现象 | 原因 |
| --- | --- |
| 页面白屏 | `assets/www/index.html` 路径不对，或 `loadUrl` 里大小写不一致 |
| `SDK location not found` | 没设 `ANDROID_HOME`，或路径指向了 SDK 的上层目录 |
| `Unsupported class file major version` | JDK 版本不对：必须 17（AGP 8.5 要求） |
| Gradle 卡在 downloading | 打开 `settings.gradle.kts` 里的阿里云镜像 |
| 装上了但闪退 | 把 `logcat` 里 `AndroidRuntime` 那段发我 |

跑通后告诉我，我们再进第二步：把本地服务搬进 App，做成**不依赖电脑、也不依赖公网**的独立版。
