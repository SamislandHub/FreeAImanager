'use strict';

const { createSearcher } = require('../index');

const q = process.argv[2] || '英伟达 最新 股价';
const engines = (process.argv[3] || 'baidu,bing').split(',').filter(Boolean);

(async () => {
  const s = createSearcher({
    engines,
    timeout: 9000,
    onEngine: (info) => console.log('[engine]', info.engine, info.ok ? `ok ${info.count}` : `fail ${info.error}`),
  });
  const out = await s(q, { limit: 8 });
  console.log(`\nquery=${out.query} took=${out.tookMs}ms engines=${JSON.stringify(out.engines)}`);
  if (Object.keys(out.errors).length) console.log('errors=', out.errors);
  out.results.forEach((r) => {
    console.log(`\n#${r.rank} [${r.engines.join('+')}] ${r.title}\n    ${r.url}\n    ${r.snippet.slice(0, 90)}`);
  });
})();