# chrome-cameraExtension

为内网档案系统提供摄像头拍照能力：通过 Chrome/Chromium 浏览器扩展，在扩展自身的安全上下文中调用摄像头拍照，并把照片回传给业务页面（照片管理系统），再走系统现有的上传接口入库。

| 子目录 | Manifest 版本 | 适用环境 |
|---|---|---|
| `camera-extension` | MV3 | Windows 新版 Chrome/Edge（Chromium ≥ 88） |
| `camera-extension-mv2` | MV2 | 国产系统浏览器等老内核环境（Chromium 53~87，普遍内置 69~87） |

两个版本功能与通信协议完全一致，业务页面无需区分。

---

## 一、背景：为什么内网页面直接调不了摄像头

照片管理系统（`vue-photoArchives`）最终前后端一起打包部署在内网服务器上，局域网内的其他电脑通过 `http://192.168.x.x` 访问。问题在于：

1. **浏览器的"安全上下文"限制**：`navigator.mediaDevices.getUserMedia`（网页调用摄像头的唯一标准入口）只暴露给**安全上下文（Secure Context）**。按 W3C 规范，安全上下文 = HTTPS 页面、`localhost`/`127.0.0.1` 等回环地址、浏览器扩展页面。`http://192.168.x.x` 是明文 HTTP，浏览器判定为不安全上下文，`navigator.mediaDevices` 直接是 `undefined`。
2. **`localhost` 救不了局域网**：`localhost` 指客户端设备自己，不是服务器，地址没法换。
3. **HTTPS 需要证书链**：内网可以用自签证书，但每台客户端都要导入信任，且 HTTPS 化会连带影响系统里其他 HTTP 资源引用。
4. **浏览器 flags 白名单**（`chrome://flags` 里把内网地址标记为"不安全地视为安全来源"）需要在**每台客户端**上手动配置，且入口隐蔽、易被还原。

**浏览器扩展是唯一不用改部署、不用改客户端配置的正解**：扩展页面运行在 `chrome-extension://` 源上，按规范**天生就是安全上下文**，与业务页面用什么协议无关。拍照在扩展里完成，照片再回传给业务页面。

### 其他方案的对比（为什么不用它们）

| 方案 | 是否需要改部署 | 是否需要客户端配置/安装 | 结论 |
|---|---|---|---|
| 全站 HTTPS + 自签证书 | 是 | 每台导入证书 | 连带影响大 |
| chrome://flags 白名单 | 否 | 每台手动配置 | 不可运维 |
| 本地桥接服务（高拍仪模式） | 否 | 每台装程序+自启 | 需开发维护本地程序 |
| Electron/WebView2 套壳 | 是 | 装壳程序 | 需维护独立客户端 |
| IE 模式 + ActiveX | 否 | IE 模式 + 注册控件 | 淘汰技术栈 |
| **浏览器扩展（本项目）** | **否** | **仅装一次扩展** | **采用** |

---

## 二、工作原理

### 2.1 组件与链路

```
业务页面 photoRetrieval.vue（http://192.168.x.x，不安全上下文）
      ↕ window.postMessage                     ↕ chrome.runtime / chrome.tabs
content.js（注入业务页面的 content script，"翻译官"）
      ↕
background.js（扩展后台：MV3 为 Service Worker / MV2 为持久化后台页）
      ↕ chrome.windows.create
capture.html + capture.js（独立拍照窗口，运行在 chrome-extension:// 安全上下文中）
      ↕ navigator.mediaDevices.getUserMedia + canvas
   摄像头（绿联 UGREEN CM717，标准 UVC 免驱，2K）
```

完整时序：

1. **探测**：用户点「拍照上传」，页面先发 `ping`（postMessage），300ms 内收到 content script 的 `pong` 即认定扩展在线；未装扩展则回退到页面内 getUserMedia 弹窗（HTTPS/localhost 环境仍可用）。
2. **发起**：页面发 `request` → content script 用 `chrome.runtime.sendMessage` 通知扩展后台。
3. **开窗**：后台 `chrome.windows.create` 打开独立拍照窗口 `capture.html?tabId=<来源页id>`，并记录"窗口 ↔ 来源页"映射（MV3 存入 `chrome.storage.session`，防止 Service Worker 被回收后丢失；MV2 用持久化后台页内存 Map）。
4. **拍照**：拍照窗口在扩展安全上下文中 `getUserMedia` 打开摄像头（分辨率按 `ideal: 2560×1440` 协商，自动优先识别 label 含 `UGREEN` 的设备，多摄像头时提供下拉切换）→ 用户点「拍照」→ `<canvas>` 抓原始帧 → `toBlob('image/jpeg')` → `FileReader` 转 base64 → 拍照后立即释放摄像头。
5. **回传**：拍照窗口用 `chrome.tabs.sendMessage(tabId, ...)` 定向发回来源页 → content script `window.postMessage` 转给页面 → 页面把 base64 还原成 `File`，`FormData` 提交到系统现有上传接口 `/photo/query/uploadPhoto`，成功后填入上传卡片，即可执行图片/人物检索。
6. **收尾**：页面收到照片或错误后解除按钮锁定；用户**直接关闭拍照窗口**时，后台监听 `chrome.windows.onRemoved`，按映射向来源页发 `cancel`，页面立即解锁并提示"拍照已取消"（另有 180 秒兜底超时）。

### 2.2 几个关键设计点

- **为什么用独立窗口而不是往页面里塞 iframe**：往业务页面注入 `chrome-extension://` 的 iframe 虽然理论上也属于扩展源，但受业务页面 CSP 的 `frame-src` 限制，且旧内核对跨源 iframe 的沙箱行为不一致；独立窗口完全脱离业务页面环境，最稳。
- **为什么照片用 base64 回传**：content script 不能落临时文件，base64 字符串是最简单可靠的跨上下文载体；2K JPEG 约 1~3MB，消息传递无压力。
- **content script 必须同步 `sendResponse`**：否则拍照窗口的 `sendMessage` 回调会收到 `The message port closed before a response was received`。
- **content script 处于隔离世界**：它能操作页面 DOM，但拿不到页面的 JS 变量；`window.postMessage` 是它与页面通信的标准通道（消息带自定义 `source` 标识防串扰）。
- **预览与照片方向**：早期版本预览用 CSS `transform: scaleX(-1)` 做镜像（模拟照镜子），而 `canvas.drawImage` 取的永远是**原始帧**，导致"预览镜像、照片正向"的观感差异；现两版均已去掉镜像，所见即所得。
- **双版本并存**：MV3 的 Service Worker 是事件驱动、会被浏览器回收，窗口映射需要 `storage.session` 持久化；MV2 的持久化后台页常驻，内存即可。`capture.html` 的 CSS 针对老内核做了适配（`inset` 拆成四边定位、flex `gap` 改 margin，这两个属性分别需要内核 87+/84+）。

### 2.3 通信协议（消息源标识统一为 `photo-archive-camera-ext`）

| 方向 | 消息类型 | 载体 | 说明 |
|---|---|---|---|
| 页面 → content | `ping` | postMessage | 探测扩展是否安装 |
| content → 页面 | `pong` | postMessage | 应答探测 |
| 页面 → content | `request` | postMessage | 请求打开拍照窗口 |
| content → 后台 | `open-capture` | chrome.runtime.sendMessage | 后台开窗 |
| 拍照窗口 → content → 页面 | `photo`（b64） | chrome.tabs.sendMessage → postMessage | 回传照片 |
| 后台 → content → 页面 | `cancel` | chrome.tabs.sendMessage → postMessage | 拍照窗口被关闭，解锁页面按钮 |
| 任意环节失败 | `error` | 同上 | 错误提示（含"扩展刚更新过，请刷新页面"的友好提示） |

---

## 三、理论引申

### 3.1 Secure Contexts（安全上下文）规范

W3C《Secure Contexts》规范定义了"潜在可信来源（potentially trustworthy origin）"：HTTPS、回环地址（`127.0.0.1`、`localhost`）、浏览器扩展源、本地文件。背后的动机是**能力与安全挂钩**——摄像头、麦克风、地理位置等强能力必须建立在"用户与服务器之间链路不可被窃听/篡改"的前提上。`http://192.168.x.x` 虽然只在内网传输，但浏览器无法区分"内网"与"被劫持的局域网"（ARP 欺骗、恶意 AP 都能明文截获摄像头画面），所以一视同仁地拒绝。这也解释了为什么回环地址例外：数据不出本机，不存在网络中间人。

### 3.2 混合内容与反向通道

HTTPS 页面引用 HTTP 子资源会被浏览器按"混合内容（Mixed Content）"拦截。反向场景很有意思：**HTTP 页面连接 `ws://127.0.0.1` 是放行的**（页面本身就不是 HTTPS，谈不上"降级"）。这正是高拍仪厂商"本地桥接服务"方案的原理基础——客户端装一个本地程序监听回环端口，网页直连它拿照片。不过 Chrome 近年推进的 Private Network Access（后更名 Local Network Access）开始对"公网/私网页面 → 回环"的访问弹权限确认，该方案长期稳定性弱于扩展方案。

### 3.3 Content Script 的隔离世界（Isolated World）

Chrome 为 content script 设计了"隔离世界"：它能看到并修改页面的 DOM，但与页面 JS 各有一套变量环境，互不可见。这既是安全设计（防止恶意页面利用扩展的特权），也决定了通信方式——**`window.postMessage` 走的是 DOM 事件层，能穿透两个世界**，而直接调用页面上的函数不行。自定义 `source` 字段是防止页面内其他模块或第三方脚本的消息串扰。

### 3.4 Manifest V2 → V3 的演进

| 维度 | MV2 | MV3 |
|---|---|---|
| 后台 | 持久化 background page（常驻） | Service Worker（按事件唤起、会被回收） |
| 状态持久化 | 内存即可 | `chrome.storage.session`（Worker 回收后可恢复） |
| UI 入口 | `browser_action` | `action` |
| 远程代码 | 允许 | 禁止（安全模型收紧） |

本项目的双版本即是这一演进的直接映射。MV3 于 Chromium 88（2021 年初）落地，新版 Chrome 已逐步停用 MV2，而国产系统浏览器受制于内核升级节奏，预计还会长期停留在 MV2 时代——双版本并存是内网交付的务实选择。

### 3.5 getUserMedia 的简史

- 2011 年 W3C 提出 Media Capture API 草案（即 getUserMedia 前身）；Chrome 21（2012 年）默认启用
- 2018 年 Chrome 68 起收紧为**仅安全上下文可用**——本项目的全部适配工作，根子就在这次收紧
- Firefox/Safari 同步执行了同样的策略，这是全行业的共识而非 Chrome 独有

### 3.6 设备枚举与权限模型

`enumerateDevices` 在未授权时返回的设备 **label 为空**（防止指纹追踪），所以本项目在**授权成功后**才拉取设备列表填充下拉框；用户手动选定摄像头后存入 `chrome.storage.local`，下次拍照免选。绿联 CM717 是标准 UVC 免驱设备，操作系统层驱动就绪后浏览器直接可用，无需厂商 SDK。

---

## 四、安装与使用

### 安装（开发者模式加载）

1. 把对应版本的文件夹拷到客户端电脑（Windows 用 `camera-extension`，国产系统用 `camera-extension-mv2`）
2. 浏览器打开扩展管理页（`chrome://extensions`）→ 开启**开发者模式** → 「加载已解压的扩展程序」→ 选中文件夹
3. **刷新业务页面**（content script 只在页面加载时注入）
4. 正式批量部署可改用企业策略强制安装自托管 CRX（`ExtensionInstallForcelist`），Windows 配注册表、Linux 配 `/etc/opt/chrome/policies/managed/*.json`

### 使用

业务页面（图像检索页）→「拍照上传」→ 弹出独立拍照窗口（自动启动摄像头、自动选中绿联设备）→ 拍照 → 预览可重拍 → 「使用照片」→ 窗口自动关闭 → 照片自动上传 → 执行图片检索/人物检索。

右上角分辨率角标显示 `2560×1440` 即代表 2K 抓帧生效。

### 常见问题

| 现象 | 原因与处理 |
|---|---|
| 提示"扩展刚更新过，请刷新本页面" | 扩展重载后旧 content script 残留，刷新业务页面即可 |
| 提示"回传失败：message port closed" | 已修复（content script 同步应答）；若复现请更新扩展文件 |
| 「拍照上传」点了没反应 | 老版本遗留的按钮锁，刷新页面；新版已支持窗口关闭即时解锁 |
| 拍照窗口黑屏 | 摄像头被其他程序占用或权限被拒，窗口内有具体提示 |
| 内核报"maximum manifest version is 2" | 内核 < 88，改用 `camera-extension-mv2` |
