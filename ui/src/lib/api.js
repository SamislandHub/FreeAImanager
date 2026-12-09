export const api = window.fai || {};

export const CHAT_ID = '__chat__';
export const NEWS_ID = '__news__';
export const BENCH_ID = '__bench__';
export const VIRTUAL_IDS = [CHAT_ID, NEWS_ID, BENCH_ID];

export const LOGIN_LABEL = {
  logged: '已登录',
  maybe: '可能有登录态',
  anon: '未登录',
  unknown: '未检测',
};

export const SEARCH_PROVIDERS = [
  { id: 'search:baidu', name: '百度 AI 摘要', model: '—', hasKey: true, search: 'baidu' },
  { id: 'search:bing', name: '必应 AI 回答', model: '—', hasKey: true, search: 'bing' },
  { id: 'search:google', name: 'Google AI 概览', model: '—', hasKey: true, search: 'google', proxyNote: true },
];

export function chatProviders(providers) {
  return (providers || []).concat(SEARCH_PROVIDERS);
}

export function availableProviders(providers) {
  return SEARCH_PROVIDERS.concat((providers || []).filter((p) => p.hasKey));
}

export function providerGroups(providers) {
  return [
    { title: 'AI 问答 · 读搜索结果页', kind: 'search', items: SEARCH_PROVIDERS },
    { title: 'API 供应商', kind: 'api', items: (providers || []).filter((p) => p.hasKey) },
  ];
}

export function proxyLabel(proxies, id) {
  const p = (proxies || []).find((x) => x.id === id);
  return p ? p.name : '';
}

export function serviceProxyLabel(service, proxies, settings) {
  if (!service) return '';
  const id = service.proxy === 'default' ? settings.defaultProxy || '' : service.proxy || '';
  return id ? proxyLabel(proxies, id) : '';
}