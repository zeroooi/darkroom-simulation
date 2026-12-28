# 暗房控制端

这是本机运行的浏览器控制界面和 Android 配置服务。项目只依赖 Node.js 自带模块，不需要 `npm install`。

## 启动

```sh
cd control
node server.js
```

默认监听 `0.0.0.0:8765`，在电脑浏览器打开 `http://localhost:8765`。Android 通过 UDP 8766 自动发现控制端，电脑的防火墙需要允许本地网络上的 UDP 8766 和 TCP 8765 通信。端口可用环境变量 `PORT` 和 `DISCOVERY_PORT` 覆盖。

实时预览默认连接本机 EOS 700D bridge `http://127.0.0.1:8787`。页面“连接地址”可编辑并保存基础地址，地址和配置一起保存在 `data/state.json`。控制端请求 bridge 的状态与能力接口、MJPEG 视频流和实时画面启停接口，并读取图像处理状态以避免在反相画面上运行自动对齐。控制页面不提供峰值对焦或反相模式的开关，bridge 保留自己的图像处理接口。

服务没有登录或配对验证，仅应在可信的本地网络中使用。

## 设备协议

- Android 每两秒向电脑 UDP 8766 发送 ASCII `DARKROOM_DISCOVER`。控制端回复 `DARKROOM_CONTROLLER 8765`，Android 用数据报来源 IP 和回复中的端口组成 HTTP 地址。
- `GET /api/state` 返回 `{config, device, presets, version}`。`config` 含 `brightness`, `yellow`, `magenta`, `cyan`，每项均为 0–100，精度 0.1。`device` 含 `connected` 和毫秒时间戳 `lastSeen`。
- Android 每两秒 `POST /api/heartbeat`，JSON 可包含 `deviceId`, `model`, `platform: "android"`。
- 浏览器使用 `GET /api/events` 订阅 Server-Sent Events `state`，控制端参数更改通过 `POST /api/config` 写入。请求体为 `{ "config": { ... } }`，也可直接传配置对象。
- 设备连续 7 秒未发送心跳时显示离线。

黄色、品红、青色按光学放大机的减色滤片处理。黄色减少蓝分量，品红减少绿分量，青色减少红分量。页面聚焦时按 Q/A 调黄色、W/S 调品红、E/D 调青色、R/F 调亮度。步进为 1，按住 Shift 时为 5，文本输入区域内快捷键不生效。

Android 当前输出色块、HEX 色值和 RGB 波形按同一 CMY 合成公式显示。预览画面上的采样矩形可拖动重选，选区平均 RGB 值每 200ms 通过 Web Worker 异步计算。当前没有接入视频流时，采样源为预览底色 `#090B0A`。接入视频元素后会对选区内视频画面取样。

实时画面和 Android 都在线、并且已选择有效视频采样区域时，可以使用“自动对齐光源”。控制端先将 Y/M/C 归零采集白光基准，以最低 RGB 通道为边界，在 ±1 容差内按 CMY 对 R/G/B 的独立减色关系直接计算滤色量。这个边界对应最亮的可接受中性色，因此 Y+M+C 总量最小。若基准画面过曝，会用确定性的二分搜索找到最高不过曝亮度。之后以新视频帧的中位数做有限次闭环修正，三个通道相对其中位值都在 ±1 以内即视为对齐。流程不会调用 AI，也不会修改预设。没有真实视频帧时不会启动自动对齐。

自动对齐核心离线测试可运行 `node --test test/*.test.cjs`。

配置和预设保存在 `data/state.json`。更改配置只修改当前值，不会改写已保存的预设。预设名称可直接在列表中编辑，加载会把其参数复制为当前值。
旧版 `blue` 和 `green` 参数会分别迁移到 `cyan` 和 `yellow`。

## 预设接口

- `POST /api/presets`，JSON `{ "name": "名称", "config": { ... } }`
- `PUT /api/presets/:id`，JSON `{ "name": "新名称" }`
- `POST /api/presets/:id/load`
- `DELETE /api/presets/:id`
- `GET /api/video-source` 与 `POST /api/video-source`，JSON `{ "baseUrl": "http://127.0.0.1:8787" }`
