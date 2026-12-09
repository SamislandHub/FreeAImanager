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
- **OpenSERP**：输出带 `engine` / `rank` 字段，本包 `results[].engines` 同义。
- 合并排序用 **RRF（Reciprocal Rank Fusion）**，不是简单拼接——跨引擎重复命中的
  条目得分翻倍，等于免费拿到了"多引擎共识"这个信号（实测里新浪财经那条就是
  `baidu+bing` 双命中，score 0.0315 明显高于单引擎的 0.0164）。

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
GET  /api/search?q=关键词&engines=baidu,bing&limit=8
POST /api/search   { "q": "关键词", "engines": ["baidu","bing"], "limit": 8 }
GET  /api/engines
GET  /health
```

返回：

```js
{
  ok: true,
  query, tookMs, cached?,
  results: [{ rank, title, url, normUrl, snippet, engines: ['baidu','bing'], score }],
  stats:   [{ id: 'baidu', ok: true, count: 9, ms: 1527 }],   // 每个引擎的成败与耗时
  errors:  { duckduckgo: 'timeout' }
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

内置三个，都在 `src/engines/`：

- **baidu.js** — `div.result.c-container` 切块，`h3 > a` 取标题，`.c-abstract` 取摘要；
  检测到 `seccaptcha` / `wappass` 验证页时**抛错而不是返回空**，让上层知道是被拦了
- **bing.js** — `li.b_algo` 切块，`h2 > a` 取标题，`.b_caption` 取摘要
- **duckduckgo.js** — HTML 版端点，`a.result__a` 的 `uddg=` 参数要解出真实地址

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
| 英伟达 最新股价 | 百度 9 + 必应 10 | 8 条 | 2.7s |
| 上证指数 今日 | 百度 8 + 必应 10 | 8 条（含 1 条双命中） | 1.7s |
| 大模型 最新进展 | 百度 9 + 必应 10 | 8 条 | 2.1s |
| 量子计算 最新进展 | 百度被验证拦截 + 必应 10 | 8 条 | 3.1s |

## 目录

```
packages/web-search/
├── index.js              入口，导出 createSearcher
├── server.js             HTTP 服务（零依赖）+ 缓存 + 演示页路由
├── src/
│   ├── index.js          createSearcher 实现
│   ├── aggregate.js      RRF 融合 / URL 归一化 / 引擎执行器
│   ├── fetcher.js        原生 fetch、跳转解析
│   ├── fetcher-curl.js   curl 抓取器（UA 轮换 + 空响应重试）
│   ├── html.js           微型 HTML 工具（无 cheerio）
│   └── engines/          baidu.js / bing.js / duckduckgo.js
├── demo/index.html       演示页
└── test/run.js           命令行实测：node test/run.js "关键词" baidu,bing
```