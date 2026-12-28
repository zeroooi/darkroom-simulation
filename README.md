# Darkroom Simulation

暗房纯色照明验证工具，由 Android 显示端和电脑控制端组成。电脑控制端可作为桌面应用安装运行，Android APK 和各平台桌面安装包会在 GitHub Releases 自动生成。

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

## 功能

- Android 设备全屏显示均匀纯色，并在应用运行时保持屏幕常亮。
- 亮度、黄色、品红、青色通道均支持 0–100、0.1 精度调节。颜色按光学放大机 CMY 减色滤片计算。黄色削减蓝色分量，品红削减绿色分量，青色削减红色分量。
- 电脑端实时显示 Android 连接状态、输出 HEX/RGB 和波形，支持旋钮、输入框、键盘快捷键及预设管理。
- 按 Q/A 调整黄色，W/S 调整品红，E/D 调整青色，R/F 调整亮度。普通步进为 1，按住 Shift 步进为 5。
- 电脑端支持接入兼容的 EOS bridge 视频流、选择画面区域取样并运行算法自动对齐。相机 bridge 是独立服务，不包含在本仓库。
- Android 端通过 USB ADB 反向端口或局域网 UDP 自动发现电脑控制端，不需要手工配对确认。

## 下载和安装

打开本项目的 [Releases 页面](https://github.com/zeroooi/darkroom-simulation/releases/latest)，下载与你的设备对应的安装包。日常使用无需安装 Node.js、Java、Android Studio 或运行命令。

### 电脑端

| 系统 | 下载文件 | 安装或运行 |
| --- | --- | --- |
| macOS | `Darkroom Controller*.dmg` 或 `.zip`（Apple Silicon 下载 arm64，Intel 下载 x64） | 打开 DMG，将应用拖入 Applications 后启动。未签名版本首次启动时，在 Finder 中按住 Control 点击应用并选择“打开”。 |
| Windows | `Darkroom Controller Setup*.exe` 或 portable `.exe` | 双击安装包并启动“Darkroom Controller”。Windows 可能提示未签名发布者，选择仍要运行。 |
| Linux | `Darkroom Controller*.AppImage` 或 `.deb` | 双击 AppImage；若桌面环境未允许执行，可在文件属性中启用“允许作为程序执行”。Debian/Ubuntu 用户也可双击 `.deb` 安装。 |

控制端启动后会打开桌面窗口并监听 TCP 8765 和 UDP 8766，供 Android 发现和连接。系统防火墙首次询问时允许本地网络通信。默认相机 bridge 地址为 `http://127.0.0.1:8787`，没有连接相机时电脑端和 Android 控制功能仍可正常使用。

### Android 端

下载 `darkroom-android-debug.apk`，传到 Android 设备后打开并按系统提示允许安装。该 APK 由 CI 使用 Android debug 签名生成，可侧载安装。首次安装来自浏览器或文件管理器的 APK 时，Android 可能要求允许该来源安装应用。

建议让 Android 设备与电脑处于同一局域网，或通过 USB 连接设备。启动 Android 应用后它会自动发现控制端，并恢复最近一次配置。更改网络后重新打开应用即可重新发现控制端。

## 使用教程

1. 从 Releases 安装电脑端 Darkroom Controller 并启动。
2. 在 Android 设备安装并打开 APK。电脑页面的 Android 状态出现在线后即可开始调节。
3. 用右侧亮度、Y/M/C 旋钮拖动调节，或在数值框输入 0–100 之间的数值。按 Enter 或离开输入框即应用。可使用页面标注的键盘快捷键。
4. 点击“添加预设”保存当前参数。加载预设只会将数值载入当前配置，之后的调节不会改写已保存预设。
5. 若要使用相机预览，将兼容 EOS bridge 启动在本机 8787 端口，或在“连接地址”中输入实际地址。确认画面有帧后，在视频区域拖出采样矩形。
6. “自动对齐光源”位于光源参数组下方。它要求 Android 在线、实时画面有帧并且已选有效区域。算法按 RGB ±1 容差校准，不使用 AI，也不会修改预设。

## 开发教程

### 环境

- Node.js 22 或更新版本，用于 Electron、Vue、Vite 和前端测试。
- Python 3.10 或更新版本，用于 FastAPI 服务和后端测试。
- JDK 17 或更新版本、Android SDK Platform 36，用于 Android 构建。
- npm 和 pip 用于安装桌面端构建依赖。

### 启动电脑控制端

安装依赖并启动 Vue 开发服务器、Electron 窗口和 FastAPI 服务：

```sh
npm ci
python3 -m venv backend/.venv
backend/.venv/bin/pip install -r backend/requirements-dev.txt
npm run dev
```

开发页面运行在 `http://127.0.0.1:5173`，FastAPI 运行在 `http://127.0.0.1:8765`。Android 继续使用 8765 上的 `/api/state`、`/api/heartbeat`、`/api/events` 和 UDP 8766 自动发现协议。若只需要检查前端构建：

```sh
npm run frontend:build
```

服务数据保存在系统用户数据目录中的 `state.json`。FastAPI 开发服务可通过 `PORT`、`HOST` 和 `DISCOVERY_PORT` 环境变量修改监听参数。

### Android 开发和安装

```sh
cd android
./gradlew testDebugUnitTest assembleDebug
```

APK 输出到 `android/app/build/outputs/apk/debug/app-debug.apk`。连接已开启 USB 调试的 Android 设备后，可运行：

```sh
./install-and-run.sh
```

### 测试

在仓库根目录运行：

```sh
npm ci
npm test
python3 -m pip install -r backend/requirements-dev.txt
python3 -m pytest backend/tests -q
cd android && ./gradlew testDebugUnitTest
```

`npm test` 会运行旧控制端协议回归测试和 Vue 3 的离线单元测试。后端测试使用 FastAPI TestClient，不需要 Android 或相机设备。本次重构的控制端源代码位于 `frontend/`，FastAPI 源代码位于 `backend/`。旧的 `control/` 目录保留为协议回归样本，不参与 Electron 发布包。

### 桌面包本地构建

```sh
npm ci
npm run frontend:build
npm run backend:build
npm run dist -- --mac
npm run dist -- --win
npm run dist -- --linux
```

构建产物位于 `release-build/`。桌面壳以独立窗口显示控制界面，Electron 包内包含服务端和网页资源。发布版数据写入操作系统用户数据目录，不写入安装目录。

## CI 与部署教程

GitHub Actions 配置位于 `.github/workflows/`。

- 每次向 `main`/`master` 推送和创建 Pull Request 时，CI 运行 Node 测试，构建 Linux 桌面包和 Android debug APK，并上传短期构建产物供检查。
- 创建版本标签后，桌面包依次构建 macOS Apple Silicon、macOS Intel、Windows 和 Linux。Android APK 与 Apple Silicon 构建并行进行。成功产物会上传到 GitHub Release。如果 Linux 构建失败或被取消，其余平台仍会发布。

发布一个版本的步骤：

```sh
git add .
git commit -m "Release v1.0.1"
git tag v1.0.1
git push origin master --tags
```

推送标签后，在 GitHub Actions 中等待 `Build and publish release` 工作流完成。最终用户可直接在 Releases 下载电脑端和 Android 安装包，不需要获取或运行源代码。APK 使用 debug 签名，适合测试和侧载分发；如需 Play 商店或正式签名发布，需另外配置 Android release keystore 和 GitHub Actions Secrets。

## 网络和隐私

控制端默认绑定所有网络接口，以便 Android 通过局域网连接。设备发现使用 UDP 8766，参数和心跳服务使用 TCP 8765。该服务没有登录鉴权，只应在可信网络中使用。不要将端口转发到公网。

相机预览连接地址可以在控制页面修改。EOS bridge 当前不随桌面安装包发布，视频、相机处理和自动对齐功能需要单独运行兼容 bridge。无 bridge 时，Android 纯色显示、亮度和 CMY 控制、预设管理仍然可用。

## 许可证

本项目自有代码采用 [MIT + NO CLAUDE（MITNC-1.0）](LICENSE)。第三方组件继续使用各自上游许可证，具体以对应依赖包附带的许可证和项目声明为准。
