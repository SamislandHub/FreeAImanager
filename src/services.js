// 默认 AI 站点目录。首次启动时写入 config.json，之后以用户配置为准（可增删改）。
const SERVICES = [
  // ---------- 对话助手（国内可直连） ----------
  { id: 'doubao',   name: '豆包',       url: 'https://www.doubao.com/chat/',            group: '对话助手', color: '#3B82F6', letter: '豆' },
  { id: 'deepseek', name: 'DeepSeek',   url: 'https://chat.deepseek.com/',              group: '对话助手', color: '#4F6BFF', letter: 'D' },
  { id: 'kimi',     name: 'Kimi',       url: 'https://www.kimi.com/',                   group: '对话助手', color: '#111827', letter: 'K' },
  { id: 'qwen',     name: '通义千问',   url: 'https://tongyi.aliyun.com/qianwen/',      group: '对话助手', color: '#6D5EF9', letter: '通' },
  { id: 'yiyan',    name: '文心一言',   url: 'https://yiyan.baidu.com/',                group: '对话助手', color: '#2A6BF2', letter: '文' },
  { id: 'chatglm',  name: '智谱清言',   url: 'https://chatglm.cn/main/alltoolsdetail',  group: '对话助手', color: '#1E63E9', letter: '智' },
  { id: 'yuanbao',  name: '腾讯元宝',   url: 'https://yuanbao.tencent.com/chat',        group: '对话助手', color: '#12A5A5', letter: '元' },
  { id: 'xinghuo',  name: '讯飞星火',   url: 'https://xinghuo.xfyun.cn/desk',           group: '对话助手', color: '#0E7CFF', letter: '火' },
  { id: 'hailuo',   name: '海螺 AI',    url: 'https://hailuoai.com/',                   group: '对话助手', color: '#F97316', letter: '海' },
  { id: 'yuewen',   name: '跃问',       url: 'https://yuewen.cn/',                      group: '对话助手', color: '#22C55E', letter: '跃' },
  { id: 'qwenchat', name: 'Qwen Chat',  url: 'https://chat.qwen.ai/',                   group: '对话助手', color: '#615CED', letter: 'Qw' },
  { id: 'ima',      name: '腾讯 ima',   url: 'https://ima.qq.com/',                     group: '对话助手', color: '#00A4FF', letter: 'ima' },
  { id: 'workbuddy', name: 'WorkBuddy', url: 'https://www.workbuddy.cn/app',            group: '对话助手', color: '#00B96B', letter: 'WB' },
  { id: 'mimo',     name: '小米 MiMo',  url: 'https://aistudio.xiaomimimo.com/',        group: '对话助手', color: '#FF6900', letter: 'Mi' },

  // ---------- AI 搜索 ----------
  { id: 'metaso',     name: '秘塔搜索', url: 'https://metaso.cn/',           group: 'AI 搜索', color: '#111827', letter: '秘' },
  { id: 'tiangong',   name: '天工 AI',  url: 'https://www.tiangong.cn/',     group: 'AI 搜索', color: '#7C3AED', letter: '天' },
  { id: 'perplexity', name: 'Perplexity', url: 'https://www.perplexity.ai/', group: 'AI 搜索', color: '#20B8CD', letter: 'P' },
  { id: 'ncn',        name: '纳米 AI 搜索', url: 'https://www.n.cn/',           group: 'AI 搜索', color: '#FF4D2D', letter: '纳' },

  // ---------- 海外服务 ----------
  { id: 'chatgpt',  name: 'ChatGPT',  url: 'https://chatgpt.com/',                  group: '海外服务', color: '#10A37F', letter: 'G' },
  { id: 'claude',   name: 'Claude',   url: 'https://claude.ai/new',                 group: '海外服务', color: '#D97757', letter: 'C' },
  { id: 'gemini',   name: 'Gemini',   url: 'https://gemini.google.com/app',         group: '海外服务', color: '#4285F4', letter: 'Gm' },
  { id: 'grok',     name: 'Grok',     url: 'https://grok.com/',                     group: '海外服务', color: '#374151', letter: 'Gr' },
  { id: 'copilot',  name: 'Copilot',  url: 'https://copilot.microsoft.com/',        group: '海外服务', color: '#0EA5E9', letter: 'Co' },
  { id: 'mistral',  name: 'Le Chat',  url: 'https://chat.mistral.ai/chat',          group: '海外服务', color: '#FF7000', letter: 'M' },
  { id: 'poe',      name: 'Poe',      url: 'https://poe.com/',                     group: '海外服务', color: '#5D3FD3', letter: 'Po' },
  { id: 'huggingchat', name: 'HuggingChat', url: 'https://huggingface.co/chat/',   group: '海外服务', color: '#FFD21E', letter: 'HF' },

  // ---------- 创作工具 ----------
  { id: 'jimeng', name: '即梦 AI',  url: 'https://jimeng.jianying.com/ai-tool/home', group: '创作工具', color: '#8B5CF6', letter: '即' },
  { id: 'kling',  name: '可灵 AI',  url: 'https://klingai.kuaishou.com/',            group: '创作工具', color: '#F43F5E', letter: '可' },
  { id: 'suno',   name: 'Suno',     url: 'https://suno.com/',                        group: '创作工具', color: '#0F172A', letter: 'S' },

  // ---------- 云平台额度（新用户免费 tokens，网页内可直接对话） ----------
  // 注意：这些平台额度用完会自动转按量计费，务必先在控制台打开「用完即停」
  { id: 'siliconflow', name: '硅基流动',  url: 'https://cloud.siliconflow.cn/playground/chat', group: '云平台额度', color: '#6C5CE7', letter: '硅' },
  { id: 'modelscope',  name: '魔搭社区',  url: 'https://modelscope.cn/studios',               group: '云平台额度', color: '#624AFF', letter: '魔' },
  { id: 'bailian',     name: '阿里百炼',  url: 'https://bailian.console.aliyun.com/',         group: '云平台额度', color: '#FF6A00', letter: '百' },
  { id: 'ark',         name: '火山方舟',  url: 'https://console.volcengine.com/ark',          group: '云平台额度', color: '#1664FF', letter: '方' },
  { id: 'qianfan',     name: '百度千帆',  url: 'https://console.bce.baidu.com/qianfan/overview', group: '云平台额度', color: '#2932E1', letter: '千' },
  { id: 'bigmodel',    name: '智谱开放平台', url: 'https://bigmodel.cn/',                     group: '云平台额度', color: '#3859FF', letter: '谱' },
  { id: 'cysuo',       name: '词元所',    url: 'https://cysuo.com/model-market',              group: '云平台额度', color: '#2468F2', letter: '词' },
  { id: 'qiniu',       name: '七牛云 AI', url: 'https://portal.qiniu.com/ai-inference/chat',  group: '云平台额度', color: '#00AAE7', letter: '七' },
  { id: 'hunyuan',     name: '腾讯混元',  url: 'https://console.cloud.tencent.com/hunyuan',   group: '云平台额度', color: '#0052D9', letter: '混' },
  { id: 'modelarts',   name: '华为云 ModelArts', url: 'https://console.huaweicloud.com/modelarts/', group: '云平台额度', color: '#CF0A2C', letter: '华' },
  { id: 'yanxi',       name: '京东言犀',  url: 'https://yanxi.jd.com/',                       group: '云平台额度', color: '#E1251B', letter: '言' },
  { id: 'openrouter',  name: 'OpenRouter', url: 'https://openrouter.ai/models?fmt=table&order=top-weekly&max_price=0', group: '云平台额度', color: '#6467F0', letter: 'OR' },
  { id: 'groq',        name: 'Groq',      url: 'https://console.groq.com/playground',        group: '云平台额度', color: '#F55036', letter: 'Gq' },
  { id: 'mimo-platform', name: 'MiMo 开放平台', url: 'https://platform.xiaomimimo.com/',    group: '云平台额度', color: '#FF6900', letter: 'Mi' },
];

// 登录态判定的「可靠指标」：能确定哪个 Cookie 代表已登录的站点写在这里。
// 没写的站点会退化为通用启发式（结果标记为「可能已登录」，不假装确定）。
const LOGIN_COOKIE_HINTS = {
  doubao: ['sessionid'],
  chatgpt: ['__Secure-next-auth.session-token', '__Secure-authjs.session-token'],
  claude: ['sessionKey'],
  perplexity: ['__Secure-next-auth.session-token'],
  grok: ['auth_token', 'sso'],
  gemini: ['SID', '__Secure-1PSID', '__Secure-3PSID'],
  poe: ['p-b'],
};

module.exports = SERVICES;
module.exports.loginCookieHints = LOGIN_COOKIE_HINTS;