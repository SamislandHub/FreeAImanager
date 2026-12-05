// OpenAI 兼容接口的供应商预设。baseUrl 都指向各家 /v1 根路径，model 可随时改。
module.exports = [
  { id: 'siliconflow', name: '硅基流动',      baseUrl: 'https://api.siliconflow.cn/v1',                  model: 'Qwen/Qwen3-8B' },
  { id: 'dashscope',   name: '阿里云百炼',    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-flash' },
  { id: 'ark',         name: '火山方舟',      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',       model: 'doubao-seed-1-6-flash-250828' },
  { id: 'bigmodel',    name: '智谱开放平台',  baseUrl: 'https://open.bigmodel.cn/api/paas/v4',           model: 'glm-4-flash' },
  { id: 'qianfan',     name: '百度千帆',      baseUrl: 'https://qianfan.baidubce.com/v2',                model: 'ernie-speed-128k' },
  { id: 'modelscope',  name: '魔搭 ModelScope', baseUrl: 'https://api-inference.modelscope.cn/v1',       model: 'Qwen/Qwen3-8B' },
  { id: 'qiniu',       name: '七牛云 AI',     baseUrl: 'https://api.qnaigc.com/v1',                      model: 'qiniu/conatus-free' },
  { id: 'cysuo',       name: '词元所',        baseUrl: 'https://api.cysuo.com/v1',                       model: 'deepseek-v4-flash-0731' },
  { id: 'moonshot',    name: '月之暗面',      baseUrl: 'https://api.moonshot.cn/v1',                     model: 'moonshot-v1-8k' },
  // MiMo 默认开着深度思考，reasoning_content 会先流一段，我们界面只渲染正文，所以默认关掉
  { id: 'mimo',        name: '小米 MiMo',     baseUrl: 'https://api.xiaomimimo.com/v1',                  model: 'mimo-v2.6-flash', body: { thinking: { type: 'disabled' } } },
  { id: 'deepseek',    name: 'DeepSeek',      baseUrl: 'https://api.deepseek.com/v1',                    model: 'deepseek-chat' },
  { id: 'openai',      name: 'OpenAI 兼容',   baseUrl: 'https://api.openai.com/v1',                      model: 'gpt-4o-mini' },
];