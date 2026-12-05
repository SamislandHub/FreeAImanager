# FreeAI Manager

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Electron](https://img.shields.io/badge/electron-45-47848F?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)]()

![FreeAI Manager 主界面](assets/screenshot-home.png)

把各家 AI 的网页版聊天入口聚合到一个 Electron 窗口里：左边一排站点，右边直接就是官网页面本身，登录一次就长期记住。

不是"套壳对话"——每个站点都是独立的真实网页会话（独立 `persist:` 分区），所以你看到的就是官网完整功能：文件上传、联网搜索、图片生成、历史记录、账号订阅全都正常。

## 启动

双击 `启动.cmd`，或者：

```bash
npm install
npm start
```

> 本机说明：F 盘新建的可执行文件无法运行（系统层面限制，`notepad.exe` 复制到 F 盘同样启动失败），所以 `启动.cmd` 里通过 `ELECTRON_OVERRIDE_DIST_PATH` 指向 C 盘的运行时
> `%LOCALAPPDATA%\FreeAI-Manager\runtime`。换一台机器使用时，把 `启动.cmd` 里那行 `set` 删掉，直接用 `npm start` 即可。

## 功能

- **站点聚合**：内置 43 个入口，分「对话助手 / AI 搜索 / 海外服务 / 创作工具 / 云平台额度」五组
- **本地 API 对话**：侧栏最上面的 `本地 API 对话` 是个虚拟站点，不走网页——填一个 OpenAI 兼容的 Key（硅基流动、百炼、方舟、千帆、智谱、魔搭、月之暗面、DeepSeek 都可）就能在同一窗口里直接对话，支持流式输出、停止生成、Markdown 渲染，历史记录存在本地
- **会话隔离**：每个站点一个独立的持久化 session，登录状态互不影响，也不会互相串号
- **状态保活**：切走的页面不会销毁，回来时聊天记录、输入框内容都还在；闲置超时（默认 30 分钟）才释放内存
- **站点管理**：搜索、添加、编辑、右键菜单、拖拽排序、删除并清除登录数据
- **页面工具栏**：前进/后退/刷新/回首页/缩放/在系统浏览器打开/开发者工具
- **UA 伪装**：去掉 Electron 标识，避免海外站点直接判定为不支持的环境
- **登录管理**：设置里四页签——登录状态看板（每个站点绿/蓝/灰点，可单站检测、手动标记）、账号密码库（DPAPI 加密，可一键填入当前登录页，可选自动填充）、备份迁移（把全部站点的 Cookie/LocalStorage 打包成加密文件，换机导入免重登）
- **AI 新闻**：侧栏第二项，多源 RSS 聚合（内置量子位、InfoQ 中文、Google AI Blog，可自行增删源、按源筛选）。主进程抓取解析，5 分钟缓存，失败的源单独标出；点标题在应用内开阅读窗看原文，已读状态本地记住。每个源按名字哈希固定一种色相，卡片左侧色标、源标签、悬停边框都跟着它走；已读卡片整体压暗；只看单源时自动收起来源标签
- **AI 评测**：侧栏第三项，把 OpenRouter 模型目录里的 472 个模型按上下文/每百万 token 价格（人民币折算）/免费与否/开源权重列出来，可搜索、只看免费、点星给自己用过的模型打分；能力榜单给 LMArena / OpenCompass / SuperCLUE 三个直达入口，不代填分数
- **深浅色**：顶栏那个月亮/太阳按钮一键切换，也可以在设置「常规 → 深色界面」里关。选择写进 `config.json`，标题栏那三个系统按钮的颜色也跟着换；同时会写 `nativeTheme.themeSource`，网页的 `prefers-color-scheme` 跟着一起变，ChatGPT 这类站点会自动切深色，不会出现窗口浅色、网页深色的割裂
- **纯本地**：配置与登录数据都只存在本机，不上传任何服务器

## 快捷键

| 操作 | 快捷键 |
| --- | --- |
| 搜索站点 | `Ctrl K` |
| 收起 / 展开侧栏 | `Ctrl B` |
| 切换下一个站点 | `Ctrl Tab` |
| 按序号切换 | `Ctrl 1-9` |
| 刷新当前页 | `Ctrl R`（`Ctrl Shift R` 强制刷新） |
| 开发者工具 | `F12` |

## 添加一个站点

点左下角「添加站点」，填名称和网页版对话地址即可（例如 `https://chat.qwen.ai/`）。名称、网址、分组、标识色都可以随时改。

## 数据位置

```
%APPDATA%\freeai-manager\config.json   站点配置
%APPDATA%\freeai-manager\Partitions\   各站点的登录会话
```

## 目录结构

```
src/main.js       主进程：窗口、WebContentsView 管理、会话隔离、IPC
src/services.js   默认站点目录
src/feeds.js      新闻 RSS 抓取与解析
src/preload.js    渲染进程安全桥
renderer/         侧边栏与工具栏界面（原生 HTML/CSS/JS，无框架）
build/            应用图标（icon-source.png 源图、icon-256/512.png、icon.ico）
```

## 图标

图标是「深色圆角卡片 + 蓝紫渐变轨道环 + 中心星芒」。已接入三处：

- 主窗口与新闻阅读窗：`src/main.js` 的 `BrowserWindow.icon` 指向 `build/icon-256.png`
- 任务栏归类：`app.setAppUserModelId('com.freeai.manager')`
- 快捷方式：根目录 `FreeAI Manager.lnk` 使用 `build/icon.ico`（7 个尺寸，16–256px）

重新生成尺寸或 ICO 时跑 `make-icon.js`（用 `nativeImage` 缩放 + 手写 ICO 容器）：先把源图放到 `build/icon-source.png`，再执行
`& "$env:LOCALAPPDATA\FreeAI-Manager\runtime\electron.exe" make-icon.js`。

## 云平台额度（新用户免费 tokens）

「云平台额度」组里的 14 个入口都是网页内可直接对话的体验中心/Playground：

| 平台 | 免费额度 | 注意 |
| --- | --- | --- |
| 硅基流动 | 新用户 16 元赠金，多款模型限时免费 | 免费模型额度有限，用尽按量计费 |
| 魔搭 ModelScope | 6 万+ 模型每日免费推理 | 需绑定阿里云账号并实名 |
| 阿里云百炼 | 70+ 模型，每款 100 万 tokens，90 天 | 仅华北2（北京）地域，需实名 |
| 火山方舟 | 每模型 50 万 tokens | 可开「安心体验模式」防超支 |
| 百度千帆 | 部分模型长期免费 + 新人额度 | 需实名 |
| 智谱开放平台 | GLM 系列有免费模型 | 需实名 |
| 词元所（cysuo.com） | 百度旗下多供应商模型市场，注册送试用额度 | 价格按供应商比价，额度小 |
| 七牛云 AI | 新用户 300 万 token；Conatus 活动期每日 1 亿 token | 活动到 12 月底，额度用尽直接拒绝、不转付费 |
| 腾讯混元 | 新用户部分模型免费额度 | 走腾讯云控制台，需实名 |
| 华为云 ModelArts | 新用户免费算力/模型体验额度 | 控制台结构偏重，首次进去要建 workspace |
| 京东言犀 | 部分模型有免费试用 | 偏行业方案，C 端入口较浅 |
| OpenRouter | 一批 `:free` 后缀模型免费额度 | 需要海外支付方式才能充，免费模型有速率限制 |
| Groq | 免费额度按模型限速，不用信用卡 | 硬上限，超了直接 429 |
| 小米 MiMo | 新用户注册送体验金（¥10 级），40 天有效；V2.6-Flash 按量 ¥0.7/¥2.1 每百万 token | 体验金仅抵 API 调用，不能买 Token Plan 套餐；Token Plan 的 key 是 `tp-` 开头、按量的是 `sk-`，两者不通用 |

**先去控制台打开「免费额度用完即停 / 安心体验模式」**，否则额度用尽会自动转按量付费。

## 登录管理

设置 → 四个页签：

| 页签 | 做什么 | 说明 |
| --- | --- | --- |
| 登录状态 | 43 个站点的登录态总览，支持单站「检测」与「标为已登录/未登录」 | 绿点＝命中该站明确的登录 Cookie；蓝点＝有会话类 Cookie 但无法确认；灰点＝未登录 |
| 账号密码 | 按站点存账号/密码，可「填入当前页」 | 密码用系统 DPAPI 加密后写进 config.json，只在填表时解密，不会替你点提交；扫码/短信登录的站点用不上 |
| 备份迁移 | 导出/导入登录会话 | 导出会先 `flushStore` 再关掉所有站点视图，打包 Cookie + LocalStorage + IndexedDB，AES-256-GCM 加密 |
| 常规 | 自动填充开关、闲置回收分钟数 | 自动填充只在页面停在登录路径（`/login`、`/passport` 等）时触发 |

备份文件格式：`FAIBK001` + 头长度 + JSON 头（含密钥）+ IV + GCM tag + 密文，明文是 gzip 后的 tar。密钥随文件存放，加密只防止别人随意打开，**文件本身必须当密码一样保管**（想做到换机可导，就不能把密钥绑死在本机 DPAPI 上）。

导入不直接覆盖正在运行的分区（Chromium 锁着 Cookies 库），而是写进 `Partitions.pending` + `partitions-restore.json`，下次启动时整体替换生效。

## 网络代理

只需要一步：**设置 → 网络代理里填一条订阅链接**，然后在下面的站点列表里勾选要走代理的站点。勾上走代理，取消就直连，改完立刻生效（对应站点的视图会重建）。

- 线路由应用自带的内核自己维护，用户不用填服务器地址、端口、协议，也不用另装任何代理软件
- **编辑站点 → 网络代理**：直连 / 走内置代理，二选一
- 侧栏里走代理的站点，网址后面会带一个蓝色「代理」小标签

实现上每个站点本来就是独立分区，代理直接下到该分区的 session（`setProxy`，`proxyBypassRules: '<-loopback>'`），互不影响。**代理必须在 `loadURL` 之前设置**，否则首屏会先用直连打一次、国外站点直接白屏。改代理会销毁并重建对应视图，而不是在活着的会话上硬切。配置里始终只保存一条指向 `127.0.0.1:<端口>` 的内核线路（`ensureKernelProxy` 保证），早期手填的多条线路会被自动收敛掉。

### 内置内核（自带代理，不依赖外部软件）

应用自带一份 [mihomo](https://github.com/MetaCubeX/mihomo)（Clash Meta）内核，作为子进程跑，**只服务本应用**：

- 不改系统代理、不做 TUN、不要管理员权限；应用退出就一起退出，不会留后台
- 设置 → 网络代理 → 填订阅地址 → 启动内核（端口默认 `17890`），线路由内核自动生成，不用手动建
- 订阅走 `proxy-providers`，内核自己按小时拉取和做健康检查，应用这边不解析订阅内容
- 订阅里的节点会出现在下拉框里（带每条节点最近一次的测速延迟），可手工锁定某条线路；选「自动选择」则由 `url-test` 组每 5 分钟自动切到延迟最低的一条，手工选择经 `store-selected` 持久化，重启后仍生效
- 「测延迟」走内核的控制器接口打 `generate_204`；没订阅时内核只有 DIRECT 出口，测延迟不通属于正常
- 内核崩溃会自动重启（最多 3 次），日志在 `%APPDATA%\freeai-manager\kernel\kernel.log`
- 内核文件位置：`%LOCALAPPDATA%\FreeAI-Manager\core\mihomo.exe`（**不能放 F 盘**，F 盘执行新写入的 exe 会 STATUS_BREAKPOINT）
- 内核是 GPL-3.0 的第三方程序，本仓库不分发它；需要时从上游 releases 自行下载解压到上面那个路径

## 已知限制

- 站点是否可用取决于其网页版自身策略（地区、登录方式、风控），本工具只负责聚合入口
- 部分站点用 `window.open` 弹出的登录页会以独立小窗打开，属于正常流程
- 打包（`npm run dist`）需要输出到可执行的磁盘位置；当前 F 盘环境下请把 `build.directories.output` 指到 C 盘

## 许可

代码以 [MIT](LICENSE) 许可开源。仓库不分发任何第三方站点内容，也不含代理内核二进制（mihomo 为 GPL-3.0 第三方程序，请自行从上游获取）。跑起来之前请确认你自己有权使用相关站点的网页版服务。

## 参与

Issue / PR 都欢迎：新站点入口、新闻源、翻译、macOS 与 Linux 上的打包适配都是缺口。提 PR 前跑一遍 `npm start`，确认站点能正常加载、切换和登录。