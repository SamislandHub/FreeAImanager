# web-search-kit

零依赖的多引擎网页搜索聚合包。**抓页面解析，不需要任何搜索 API Key**。

整个 `packages/web-search` 目录拷到别的项目就能直接用——没有 runtime 依赖，
只要 Node 18+（有全局 `fetch`）或 Electron 主进程。

## 为什么是自己抓页面

本项目的免费模型不支持 function calling，所以不走"模型自己调工具"。
做法是本地跑一条检索管线：**先搜 → 把结果塞进上下文 → 让模型基于材料作答并标引用**。

参考实现：
- **SearXNG**：引擎契约是 `build_url` + `parse`，结果统一成 `{title, url, content}` 再合并。
  本包的插件接口照这个思路定的。
- **OpenSERP**：输出带 `engine` / `rank` 字段，本包 `results[].engines` 同义。
- 合并排序用 **RRF（Reciprocal Rank Fusion）**，不是简单拼接——跨引擎重复命中的
  条目得分更高，等于免费拿到了"多引擎共识"这个信号。

SearXNG 本身没做成依赖：它是 Python + Docker，桌面端装不动，且公共实例基本禁用了
JSON 接口。将来需要用，可以写个插件把 SearXNG 的 `/search?format=json` 包成引擎。

## 用法

```js
const { createSearcher } = require('./packages/web-search');

const search = createSearcher({
  engines: ['baidu', 'bing'],
  timeout: 8000,
  onEngine: (i) => console.log(i.engine, i.ok, i.count),
});

const { results, errors, tookMs } = await search('英伟达 最新股价', { limit: 8 });

for (const r of results) {
  console.log(r.rank, r.title, r.url, r.engines.join('+'));
}
```

返回结构：

```js
{
  query, tookMs,
  results: [
    { rank, title, url, normUrl, snippet, engines: ['baidu','bing'], score }
  ],
  errors: { duckduckgo: 'timeout' },   // 哪个引擎挂了、为什么
  engines: [{ id: 'baidu', count: 10 }]
}
```

## 选项

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `engines` | `['baidu','bing','duckduckgo']` | 启用哪些引擎 |
| `plugins` | — | 额外插件（数组或 `{id: plugin}` 对象），同 id 覆盖内置 |
| `fetch` | 全局 fetch | 自定义抓取器，见下 |
| `timeout` | 8000 | 单引擎超时（毫秒），失败自动重试一次 |
| `retry` | 1 | 额外重试次数 |
| `resolve` | true | 是否把 百度/必应 的跳转链接解成真实地址 |
| `rrfK` | 60 | RRF 平滑常数，越小越偏向各引擎的头部结果 |
| `onEngine` | — | 单引擎完成回调 `({engine, ok, count, error})` |

## 写一个引擎插件

一个插件就是一个对象，只有四个关键字段：

```js
module.exports = {
  id: 'myengine',
  name: '我的引擎',
  weight: 1,                 // 参与 RRF 时的权重，可信度高的给 1，易被拦的给 0.9
  needsProxy: false,         // 仅提示，由宿主决定是否走代理

  // 只负责拼 URL 和请求头
  buildRequest(query, opts) {
    return { url: `https://example.com/search?q=${encodeURIComponent(query)}`, headers: {} };
  },

  // 只负责把 HTML 变成 [{title, url, snippet}]
  parse(html) {
    return [];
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

内置引擎在 `src/engines/`，可以直接照着改：

- **baidu.js** — `div.result.c-container` 切块，`h3 > a` 取标题，`.c-abstract` 取摘要
- **bing.js** — `li.b_algo` 切块，`h2 > a` 取标题，`.b_caption` 取摘要
- **duckduckgo.js** — HTML 版端点，`a.result__a` 的 `uddg=` 参数要解出真实地址

三个引擎都用 `parse` 纯函数，不依赖 DOM，所以可以离线拿快照做单测。

## 注入自定义抓取器

桌面端最常见的需求是**走代理**和**过验证**。抓取器签名：

```js
async function myFetch(url, { headers, timeout, signal, method, redirect }) {
  // 返回 { html, finalUrl } 就够了，resolve 跳转时会读 location
  return { html: '...', finalUrl: url, location: '' };
}
```

两种接法：

1. **代理**：用 undici 的 `ProxyAgent` 包一层，适合 DuckDuckGo / Google。
2. **Electron 隐藏窗口**：`new BrowserWindow({ show: false })` + `loadURL`，能执行 JS、
   带 Cookie、过百度安全验证。代价是慢（1.5–3s）且占内存，建议只在直接抓取被拦时降级使用。

```js
const search = createSearcher({
  engines: ['baidu', 'bing'],
  fetch: async (url, opts) => {
    const html = await fetchByHiddenWindow(url);   // 宿主自己实现
    return { html, finalUrl: url };
  },
});
```

## 已知限制

- **DuckDuckGo 国内直连不通**，默认 `needsProxy: true`，没代理会超时（8s 后报错，不影响其他引擎）。
- **百度可能返回安全验证页**。内置 `parse` 检测到「百度安全验证」会返回空数组，
  表现为该引擎成功率下降而不是抛错——这种情况换隐藏窗口抓取器。
- **链接解析是 HEAD 单跳**。百度 `link?url=` 偶尔需要点开才给 Location，失败时保留原链接，
  结果里会多一个 `sourceRedirect` 字段供排查。
- **不做时效性判断**。搜索引擎自己会把旧闻排上来（实测"2026年12月美联储议息会议"
  会混进 2025 年的新闻），需要的话在 prompt 里要求模型看摘要里的日期。
- **无分页**。`opts.page` 各引擎都支持，但默认只抓第一页。

## 实测（2026-12-09，本机直连，无代理）

| 查询 | 引擎 | 结果数 | 耗时 |
| --- | --- | --- | --- |
| 英伟达 最新 股价 | baidu + bing | 10 + 9 → 融合 9 条 | 1.2–1.4s |
| 2026年12月 美联储 议息会议 | baidu + bing | 9 + 9 → 融合 9 条 | 3.5s（bing 抖动重试） |
| openai news | duckduckgo | 0 | 9s 超时（无代理） |

跨引擎去重是有效的：雪球、东方财富两条在百度和必应都出现，被合并成一条并标 `baidu+bing`。

## 目录

```
packages/web-search/
├── index.js              入口，导出 createSearcher
├── src/
│   ├── index.js          createSearcher 实现
│   ├── aggregate.js      RRF 融合 / URL 归一化 / 引擎执行器
│   ├── fetcher.js        默认 fetch、跳转解析
│   ├── html.js           微型 HTML 工具（无 cheerio）
│   └── engines/          baidu.js / bing.js / duckduckgo.js
└── test/run.js           命令行实测：node test/run.js "关键词" baidu,bing
```