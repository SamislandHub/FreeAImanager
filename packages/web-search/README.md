# web-search-kit

零依赖的多引擎网页搜索聚合包。**抓页面解析，不需要任何搜索 API Key**。

整个 `packages/web-search` 目录拷到别的项目就能直接用——没有 runtime 依赖，
只要 Node 18+ 和系统自带的 `curl`（Windows 10/11、macOS、主流 Linux 都有）。

## 为什么是自己抓页面

本项目的免费模型不支持 function calling，所以不走"模型自己调工具"。
做法是本地跑一条检索管线：**先搜 → 把结果塞进上下文 → 让模型基于材料作答并标引用**。

参考实现：
- **SearXNG**：引擎契约是 `build_url` + `parse`，结果统一成 `{title, url, content}` 再合并。
  本包的插件接口照这个思路定的。
- **OpenSERP**：输出带 `engine` / `rank` 字段，本包 `groups[].items` 同义。
- 合并排序用 **RRF（Reciprocal Rank Fusion）**，但**默认关闭**：多引擎默认各出各的、
  分栏展示，需要合并视图时传 `merge: 1`。原因很实际——融合会去重，10+10 条可能
  只剩 6 条，而用户往往想看到每个引擎的完整列表。

## 两种用法的区别

| 模式 | 返回 | 用途 |
| --- | --- | --- |
| 默认（`merge: 0`） | `groups: [{id, name, ok, ms, items}]`，每引擎各自最多 `limit` 条 | 界面分栏展示，条数不被去重削减 |
| 融合（`merge: 1`） | `results` 按 RRF 排序，`groups` 也在 | 塞给模型做上下文，跨引擎共识排前面 |

## 两种用法

### 1. 直接 require

```js
const { createSearcher } = require('./packages/web-search');
const { createCurlFetch } = require('./packages/web-search/src/fetcher-curl');

const search = createSearcher({
  engines: ['baidu', 'bing'],
  fetch: createCurlFetch(),        // 强烈建议用 curl 抓取器，原因见下
  timeout: 12000,
});

const { results, errors, tookMs } = await search('英伟达 最新股价', { limit: 8 });
```

### 2. 跑成 HTTP 服务

```bash
node packages/web-search/server.js            # http://127.0.0.1:7711
node packages/web-search/server.js --port=8080
```

打开 `http://127.0.0.1:7711` 就是演示页，可以直接搜、可以分享
`/?q=关键词` 的链接。

接口：

```
GET  /api/search?q=关键词&engines=baidu,bing,sogou&limit=10&merge=0
POST /api/search   { "q": "关键词", "engines": ["baidu","bing"], "limit": 10, "merge": 0 }
GET  /api/engines
GET  /health
```

返回（`merge=0`，默认）：

```js
{
  ok: true, query, tookMs, merged: false, cached?,
  groups: [
    { id: 'bing', name: '必应', ok: true, ms: 535, count: 10,
      items: [{ rank, title, url, snippet }] },
    { id: 'sogou', name: '搜狗', ok: false, count: 0,
      error: '被搜狗反爬拦截（需要验证码）', items: [] }
  ],
  stats, errors
}
```

服务层做了三件工程上的事：

1. **60 秒内存缓存 + 磁盘缓存**（`.cache/search-cache.json`），同一个查询连点不会重复打引擎；
2. **单飞（single-flight）**，同一查询并发进来只发一次请求；
3. **失败降级**，全引擎都挂时返回上一次的旧结果并标 `stale: true`，前端不会空屏。

## 抓取层：为什么默认用 curl 而不是 fetch

这一条是实测踩出来的，很关键。

| 抓取方式 | 必应返回值 |
| --- | --- |
| node 内置 `fetch`（undici） | `200` + **0 字节空 body** |
| 系统 `curl` | `200` + 106–112KB 正常结果页 |

undici 的 TLS / HTTP 头指纹跟真实浏览器差得远，搜索引擎直接给空白页，
不报错、不封 IP，就是让你以为"没结果"。所以 `src/fetcher-curl.js` 用
`child_process` 调 `curl`，并且顺手做了两件事：

- **UA 轮换 + 空响应重试**：Chrome / Edge / Firefox / Safari 四个 UA 轮着用，
  拿到空 body 就歇 350–850ms 换下一个。反爬是"软"的，这么一来成功率从
  「时好时坏」变成基本稳定。
- **可选 cookie jar**（`createCurlFetch({ jar })`）：默认关闭，因为多引擎并发
  会同时读写同一个 jar 文件。需要复用 Cookie 时由宿主显式打开。

## 写一个引擎插件

一个插件就是一个对象，四个关键字段：

```js
module.exports = {
  id: 'myengine',
  name: '我的引擎',
  weight: 1,                 // 参与 RRF 的权重，可信度高的给 1，易被拦的给 0.9
  needsProxy: false,         // 仅提示，由宿主决定是否走代理

  buildRequest(query, opts) {
    return { url: `https://example.com/search?q=${encodeURIComponent(query)}`, headers: {} };
  },

  parse(html) {
    return [{ title, url, snippet }];
  },
};
```

注册：

```js
const search = createSearcher({
  engines: ['baidu', 'myengine'],
  plugins: [require('./my-engine')],   // 或 { myengine: require('./my-engine') }
});
```

内置五个，都在 `src/engines/`：

- **baidu.js** — `div.result.c-container` 切块，`h3 > a` 取标题，`.c-abstract` 取摘要；
  检测到 `seccaptcha` / `wappass` 验证页时**抛错而不是返回空**
- **bing.js** — `li.b_algo` 切块，`h2 > a` 取标题，`.b_caption` 取摘要（最稳的一个）
- **sogou.js** — `div.reactResult|vrwrap` 切块，`h3` 取标题，`<a>` 在 h3 外层所以取块内第一个链接；
  链接是 `/link?url=…` 相对路径，需要拼域名再解析
- **google.js** — `div.g|MjjYud` 切块，需代理（`needsProxy: true`）
- **duckduckgo.js** — HTML 版端点，`a.result__a` 的 `uddg=` 参数要解出真实地址，需代理

## 选项

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `engines` | `['baidu','bing','duckduckgo']` | 启用哪些引擎 |
| `plugins` | — | 额外插件，同 id 覆盖内置 |
| `fetch` | 全局 fetch | 建议传 `createCurlFetch()` |
| `timeout` | 8000 | 单引擎超时（毫秒） |
| `retry` | 1 | 额外重试次数；被风控拦截时不再重试 |
| `resolve` | true | 把 百度/必应 的跳转链接解成真实地址 |
| `rrfK` | 60 | RRF 平滑常数，越小越偏向各引擎的头部结果 |
| `onEngine` | — | 单引擎完成回调 `({id, ok, count, ms, error})` |

## 从搜索结果到「能给模型用」的上下文

搜索结果本身只是一堆标题 + 180 字摘要，直接塞给模型只能回答很浅的问题。
完整的管线是这样，本包实现了前四步，第五步交给宿主调模型：

```
查询
 └─① 多引擎搜索           search()      → 每引擎 10 条 {title, url, snippet}
     └─② 相关性校验        relevance    → 丢掉引擎降级时返回的无关结果
         └─③ 抓正文        readMany()   → 并发抓取，失败顺延下一篇
             └─④ 提取正文   extract()    → 去导航/广告/站点简介，只留正文段落
                 └─⑤ 打包     buildContext → 按预算截断，编号 [1][2]，附 URL
                     └─⑥ 模型作答          → 强制按编号引用来源
```

### ② 相关性校验（最容易被忽略的一步）

搜索引擎识别不出查询时会**静默降级**，不报错、返回 200、结构完整：

```
请求「九章四号 量子计算」→ 返回一屏「九（汉语文字）_百度百科」「9（自然数之一）」
```

不校验的话这 10 条会被当成资料喂给模型。`src/relevance.js` 把查询分词后，
要求每条结果至少命中一半关键词，全不命中就整批丢弃并把该引擎标为失败。

### ④ 正文提取

`src/extract.js` 是 Readability 的简化版，零依赖：

1. 砍掉 `script/style/nav/footer/aside/header/form` 这些一定不是正文的标签；
2. 抽出所有 `p / h1-6 / li / pre / blockquote`；
3. 丢掉链接密度 > 55% 的块（导航、相关推荐）和命中站点模板话术的块（备案号、更多+）；
4. **滑动窗口找正文区间**——顶部挂着几百字站点简介的政府站、机构站，单看每段都像正文，
   但真正的正文是「一段连续的、每段都不短的文字」，导航则是「一堆短块夹着长块」。

实测：中科院那篇从 1620 字降到 834 字，削掉的正是建院史和平台介绍。

### ⑤ 打包

`buildContext(docs, { budget, perDoc })` 按字符预算截断（中文 1 字 ≈ 0.7 token），
每篇带上 `[编号] 标题（日期）+ URL`。`buildPrompt()` 生成带约束的提示词：

```
请只依据上面的资料回答「…」。要求：
1. 每一条事实结论后面用 [编号] 标注来源；
2. 资料里没有的不要编，缺什么就直说资料不足；
3. 资料之间说法冲突时，把冲突点摆出来；
4. 先给结论，再给依据。
```

### 接口

```bash
# 单篇正文
GET /api/read?url=https://...

# 搜索 → 抓正文 → 打包（不调模型，prompt 一并返回，宿主自己发）
GET /api/context?q=量子计算 九章&engines=bing&top=3&budget=8000
```

`/api/context` 返回 `{ context, sources: [{index,title,url,chars}], prompt, read: {ok, tried, failed} }`。

### 实测

| 查询 | 抓取 | 正文 | 耗时 |
| --- | --- | --- | --- |
| 量子计算 九章 | 3/9 篇成功 | 2064 字 | 4.2s |
| 量子计算 | 1/3 篇成功 | 1590 字 | 4.7s |

失败的基本是百度百科（安全验证）和知乎（反爬占位页）。所以要多读几篇备选——
`/api/context` 会按 `top × 3` 去读，够 `top` 篇就停。HTTP 层面不失败，
但抓不到正文的结果会被明确标记在 `read.failed` 里，不会静默变成空上下文。

## 直接当搜索助手用（接模型）

`/api/ask` 把上面五步串起来，最后交给任意 OpenAI 兼容接口：

```bash
# 配置：复制 config.example.json → config.local.json 填 baseUrl / apiKey / model
# 也可以用环境变量 ASK_BASE_URL / ASK_API_KEY / ASK_MODEL
POST /api/ask  { "q": "九章四号有什么突破", "engines": "baidu,bing", "top": 3, "mode": "auto" }
```

`mode` 为 `auto`（默认，模型自己判断要不要联网）/ `always` / `never`，见下文。

返回 SSE 流，前端按顺序收：

```
{ "type": "stage",    "stage": "judge" | "search" | "read" | "summary" | "answer" }
{ "type": "decision", "search": true, "why": "实时价格需联网", "query": "黄金价格 今日 每克", "source": "model" }
{ "type": "sources",  "sources": [{index,title,url,site,tier,chars}], "summary": "…", "read": {ok,tried} }
{ "type": "delta",    "text": "增量文本" }
{ "type": "done",     "tookMs": 12300, "read": {ok,tried,failed}, "direct": false }
{ "type": "error",    "error": "…" }
```

判定不用搜时没有 `sources`，`done.direct` 为 `true`。

浏览器打开 `http://127.0.0.1:7711/` 就是助手界面，`/?q=问题` 可直链。

### 来源分档（避免自媒体洗稿被当成事实）

同一个查询里，中科院官网和网易号洗稿文会一起出现，而洗稿文往往写得更"好读"、
术语塞得更满，模型会优先采信它。实测出现过把 `A3B` 解释成
"Adaptive Attention with Bandwidth Optimization" 这种编造出来的东西。

所以候选按 `相关度 × 0.7 + 来源权重 × 0.1` 重排，正文里给每篇标上档次：

| 档次 | 例子 | 提示词里的处理 |
| --- | --- | --- |
| 权威 | gov.cn / edu.cn / 官方文档 / arxiv | 可直接当事实陈述 |
| 媒体 | 新华网 / 澎湃 / 机器之心 | 正常引用 |
| 门户 | 网易 / 腾讯 / 搜狐转载 | 精确数字、技术缩写需交叉验证 |
| 自媒体 | 知乎 / 百家号 / 百科 | 只能写成「有文章称…」 |

### 三个刻意的"宁缺毋滥"

1. **相关性全灭就直接报错**，不关掉校验去"捡漏"。捡回来的必然是引擎降级结果。
2. **正文不到 200 字或命中反爬占位页就判失败**，不拿半张验证码页去喂模型。
3. **抓不到正文就不编摘要**，宁可少一篇。

实测（本机，必应 + 百度）：

| 查询 | 搜索 | 抓取 | 首字 | 完成 | 答案 |
| --- | --- | --- | --- | --- | --- |
| 九章四号 量子计算 突破 | 2.4s | 3/7 篇 | 12.2s | 15.8s | 1519 字，含指标表与来源冲突说明 |
| Qwen3.5 35B A3B 是什么架构 | 2.4s | 3/9 篇 | 3.9s | 8.7s | 834 字，主动标注自媒体不可信部分 |

### 顺带拿到引擎自己的 AI 摘要

搜索结果页顶部有一张引擎生成的摘要卡（百度叫「AI 摘要」，必应叫 Copilot 回答）。
主进程里的 `src/websearch.js` 是靠 Electron webContents 加载页面读 DOM 拿的；
实测百度这张卡是**服务端渲染**的，纯 HTTP 抓 HTML 就能拿到，不用开浏览器：

| 引擎 | 卡片标记 | 状态 |
| --- | --- | --- |
| 百度 | `tpl="new_baikan_index"`（AI 摘要）+ `tpl="right_citation_aggregated"`（权威来源） | 已实现，约 1300 字 |
| 必应 | `li.b_ans` | 待适配 |
| Google | `div.hdzaWe` | 待适配 |

插件里加一个可选方法就算接入，不实现也不影响：

```js
parseSummary(html)  // → { text, kinds: ['AI摘要','权威来源'], chars } | null
```

摘要以 `[S]` 编号排在上下文最前面，提示词里明确：可以用它把握结构和术语，
但具体数字要以 `[1][2]` 的原文为准，两边冲突以原文为准，引用摘要时写 `[S]`。

实测（1315 字摘要 + 2 篇原文，原文只是网易视频页、几乎没内容）：

> 「2026 年 11 月获世界互联网大会领先科技奖」——此信息仅见于引擎摘要 [S]，
> 未能在原文 [1][2] 中交叉验证，读者可自行核实。

模型自己就把「摘要说的」和「原文能证的」分开了。这也是摘要卡值得用的原因：
它覆盖面比单篇正文宽，但 credibility 层级的区别必须显式告诉模型，否则它会把摘要当原文转述。

## 让它先想一下要不要联网

不是每个问题都值得搜。「`==` 和 `===` 有什么区别」去搜一遍，除了多花十秒、
捞回一堆博客园文章，没有任何好处；反而可能被低质文章带偏。

真实 AI 助手（包括 ChatGPT、豆包）都是这个思路：模型自己判断。
我们的模型是 `qwen4-35b-a3b` 这类第三方 OpenAI 兼容接口，**不一定支持 function calling**，
所以不走「模型调 search 工具」，而是用一个更便宜的办法：

> 只问它一句「这问题要不要联网？」，120 token、`temperature=0`、关掉思维链，只让它吐 JSON。

```
{ "search": true, "query": "黄金价格 今日 每克", "why": "实时价格需要联网" }
```

实现在 `src/router.js`：

```js
const { decide } = require('./src/router');
const d = await decide(llm, '现在黄金多少钱一克', { today: '2026-12-09' });
// { search: true, query: '黄金价格 今日 每克', why: '实时价格需要联网', source: 'model' }
```

提示词里只放三类信号：当前日期（模型不知道「今天」是哪天）、更新时间敏感清单
（价格、比分、政策、版本号、人事、财报）、免搜清单（闲聊、写代码、翻译、常识、改写）。
解析用括号配对抠 JSON，容忍 ```json 包裹和前后废话；模型抽风时退到 `TIMELY` 正则兜底，
**错了宁可多搜一次**——多搜只是慢几秒，漏搜会给出过期答案。

**顺带赚到一次查询改写**。模型给出 `search` 的同时会顺手把问题压成检索词：

| 原问题 | 检索词 |
| --- | --- |
| 九章四号量子计算原型机有什么突破 | 九章四号 量子计算原型机 突破 |
| 现在黄金多少钱一克 | 黄金价格 今日 每克 |

中文长问题直接丢给搜索引擎命中率很差（引擎会整句切词，还带「有什么」这种噪声），
改写后好很多。回答仍然针对**原问题**，检索词只用于搜索。

### 三档开关

`POST /api/ask` 的 `mode`：

| mode | 行为 |
| --- | --- |
| `auto`（默认） | 模型判断，判断不出就走兜底 |
| `always` | 强制搜索（用户想自己确认时） |
| `never` | 直接用自己的知识答，不搜 |

`auto` 的判断耗时 450–700ms（首次冷启动 2.4s），相比搜索的 6–15s 可以忽略。
判定不需要搜时走 `direct` 分支：`stage:'answer', direct:true` → `delta` → `done{direct:true}`，
**不产生 sources，也不要求标引用**，system prompt 要求「不确定就直说不确定」。

实测 8/8 判断正确：

| 问题 | 判断 | 理由 |
| --- | --- | --- |
| 你好，你是谁 | 不搜 | 自我介绍 |
| JS 里 `==` 和 `===` 有什么区别 | 不搜 | 语言基础概念 |
| 帮我写个冒泡排序 | 不搜 | 通用算法 |
| 把这句话翻译成英文：今天天气不错 | 不搜 | 简单翻译 |
| 九章四号量子计算原型机有什么突破 | 搜 | 具体型号需确认最新信息 |
| 现在黄金多少钱一克 | 搜 | 实时价格 |
| Qwen3.5 35B A3B 采用什么架构 | 搜 | 2026 年新模型 |
| 2026 年新能源车购置税政策是什么 | 搜 | 具体政策 |

同一台机器对比：不搜的问题 4.1s 出 926 字，搜的问题 12.1s 出 1337 字（含抓 6 篇正文）。

## 更彻底的做法：直接上 function calling

上面那套「先问一句要不要搜」是绕路。真正的做法是把搜索注册成工具，让模型在推理里自己决定 ——
前提是模型支持 tool calls。这台 `qwen4-35b-a3b` **支持**，实测：

```js
tools = [{ type:'function', function:{ name:'web_search', parameters:{ query } } }]
```

| 输入 | 模型行为 |
| --- | --- |
| 现在黄金多少钱一克 | 一次吐 **2 个并行** `web_search`：`今日黄金价格 每克` + `gold price today per gram`，还自己分了百度/必应 |
| 九章四号量子计算原型机有什么突破 | 1 个 `web_search`，query 直接写成 `九章四号 量子计算原型机 突破` |
| JS 里 == 和 === 有什么区别 | 不调工具，直接流式作答 |
| 帮我写个快排 | 不调工具 |

比固定管线强的地方很具体：**它能自己拆查询、自己挑引擎、自己选域名**。实测「现在黄金多少钱一克」
它第一轮就抓到了 `sge.com.cn`（上海黄金交易所官网），而固定管线按权重排序给出的是几个门户行情页。

### 两个必须踩过才知道的坑

**① 带 tools 时不能关思维链。** 为了省 token 加 `enable_thinking: false`，模型立刻不调工具了，
拿旧知识硬答「黄金 1131 元/克」。工具调用本身就是一种推理，砍掉思维链等于砍掉决策。

**② 别给它第二轮工具。** 放开到 2 轮之后，「九章四号有什么突破」的第二轮它去搜「九章三号」，
抓回来 3 篇祖冲之三号的长文，最后给出「目前公开资料中没有九章四号这一型号」——明明第一篇
就是中科大官网的《中国科大成功研制"九章四号"》。上下文里的同类噪声一多，它就被带跑了。
现在 `maxRounds = 2`（一轮工具 + 一轮作答），并在 system 里明说「不要拿相近型号顶替」。

### 工具设计

只给两个，够用且不容易乱：

| 工具 | 作用 | 返回 |
| --- | --- | --- |
| `web_search(query, engines?)` | 跑完整检索管线（引擎 → 相关性校验 → 抓正文） | `[N] 标题｜域名｜权威档｜字数` + 正文 |
| `read_url(url)` | 单篇正文 | 同上 |

编号是**全局连续**的：多轮工具调用里读到的页面统一编号，模型引用 `[5]` 就是第 5 篇，
前端 `sources` 数组下标一一对应，不会串。

正文里显式写了来源档次（`新华网｜权威档`），因为模型不认识 `ah.xinhuanet.com` 是新华社 ——
不写它就当成"门户档"，答案里会冒出一句「仅见于门户来源，建议核实」这种自我拆台的话。

### 延迟对比（同一台机器，同一批问题）

| 模式 | 不搜的问题 | 要搜的问题 |
| --- | --- | --- |
| 两段式（judge） | 4.1s | 12.1s |
| 工具模式（agent） | 13.9s | 13.5–21s |
| 自动（先 judge 再决定，默认） | 4.9s | 11.6–13.5s |

工具模式最慢是因为带 tools 的请求要思考，首字 6 秒起。所以 `/api/ask` 默认走 `auto`：
先用 120 token 判一句要不要联网，不用搜就直接答（4.9s），要搜才进工具循环 ——
这样两头都不吃亏，`mode` 可以显式指定覆盖。

四档 `mode`：

| mode | 行为 |
| --- | --- |
| `auto`（默认） | 先快速判断，要搜才进工具循环 |
| `agent` | 直接进工具循环，纯靠模型自己决定 |
| `always` | 强制进工具循环，第一轮 `tool_choice: 'required'` |
| `never` | 不传工具，用自身知识答 |

## 已知限制

- **会被软限流**。同一个 IP 连着打十几次搜索引擎，之后会收到 `200` 空 body 或者
  直接跳到验证页。实测间隔 1–3 分钟后自动恢复。所以：缓存是必需品，别在前端取消。
- **百度这条 IP 会被要求做人机验证**（302 到 `seccaptcha`）。表现是 `stats` 里
  `baidu: ok=false`，错误信息写明被拦截。这时候有两条路：等几分钟，或者换成
  Electron 隐藏窗口抓取（真实浏览器指纹 + Cookie，能过）。
- **DuckDuckGo 国内直连不通**，标了 `needsProxy`，没代理一定超时。
- **链接解析是 HEAD 单跳**，百度 `link?url=` 偶尔需要点开才给 Location，
  失败时保留原链接并附 `sourceRedirect` 字段。
- **不做时效性判断**。搜索引擎自己会把旧闻排上来（实测"2026年12月美联储议息会议"
  会混进 2025 年的新闻），需要的话在 prompt 里要求模型看摘要里的日期。
- **摘要清洗是尽力而为**。百度百科、推广位会把 JSON 碎片和广告文案混进结果块，
  已经过滤了常见形态（`"link":"…"`、`限时优惠`、`点击查看全文` 等），但不可能穷举。

## 实测（2026-12-09，本机直连，无代理）

| 查询 | 引擎 | 结果 | 耗时 |
| --- | --- | --- | --- |
| 量子计算 最新进展 | 必应 10 条 + 百度 4 条 + 搜狗被拦 | 14 条 | 2.4s |
| 量子计算 最新进展 | 百度 9 + 必应 10 + 搜狗 7（三者同时可用时） | 26 条 | 4.2s |
| 上证指数 今日 | 百度 8 + 必应 10 | 18 条 | 1.7s |
| 大模型 最新进展 | 百度 9 + 必应 10 | 19 条 | 2.1s |

引擎可用性（本机 IP，一天内测了几十次之后的状态）：

| 引擎 | 稳定性 | 备注 |
| --- | --- | --- |
| 必应 | ★★★★ | 软限流，空 body 后几十秒恢复，UA 轮换能兜住 |
| 百度 | ★★ | 频繁 302 到 `seccaptcha` 人机验证；验证期间只吐几条结果 |
| 搜狗 | ★★ | 首次可用，之后持续返回 4KB 验证页，Cookie 预热也过不去 |
| Google / DDG | — | 国内直连超时，必须代理 |

## 目录

```
packages/web-search/
├── index.js              入口，导出 createSearcher
├── server.js             HTTP 服务（零依赖）+ 缓存 + 演示页路由
├── src/
│   ├── index.js          createSearcher 实现（groups 分栏 / RRF 融合两条路径）
│   ├── aggregate.js      RRF 融合 / URL 归一化 / 引擎执行器
│   ├── fetcher.js        原生 fetch、跳转解析
│   ├── fetcher-curl.js   curl 抓取器（UA 轮换 + 空响应重试）
│   ├── html.js           微型 HTML 工具（无 cheerio）
│   ├── extract.js        正文提取（Readability 简化版）
│   ├── reader.js         抓正文 + 质量闸门
│   ├── relevance.js      2-gram 相关性校验
│   ├── context.js        [S]/[N] 打包 + 提示词
│   ├── rank.js           来源分档与排序
│   ├── llm.js            OpenAI 兼容流式客户端（零依赖，支持 tools）
│   ├── router.js         要不要联网的判断器 + 查询改写
│   ├── agent.js          function calling 工具循环（web_search / read_url）
│   └── engines/          baidu / bing / sogou / google / duckduckgo
├── demo/index.html       演示页
└── test/run.js           命令行实测：node test/run.js "关键词" baidu,bing
```