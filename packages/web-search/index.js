'use strict';

/**
 * web-search-kit —— 零依赖多引擎网页搜索聚合
 *
 * 用法：
 *   const { createSearcher } = require('./packages/web-search');
 *   const search = createSearcher({ engines: ['baidu', 'bing'] });
 *   const { results } = await search('关键词', { limit: 8 });
 *
 * 结果结构：
 *   { rank, title, url, normUrl, snippet, engines: ['baidu','bing'], score }
 */

const { createSearcher, BUILTIN } = require('./src/index');
const { fuse, normalizeUrl, normTitle } = require('./src/aggregate');
const { defaultFetch } = require('./src/fetcher');

module.exports = { createSearcher, BUILTIN, fuse, normalizeUrl, normTitle, defaultFetch };