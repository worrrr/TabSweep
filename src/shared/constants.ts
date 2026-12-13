import type { GroupCategory, GroupDefinition, ExtensionSettings, AIProvider } from './types'

export const GROUP_DEFINITIONS: Record<GroupCategory, GroupDefinition> = {
  work:   { color: 'blue',   labelKey: 'groupWork' },
  dev:    { color: 'green',  labelKey: 'groupDev' },
  learn:  { color: 'purple', labelKey: 'groupLearn' },
  social: { color: 'cyan',   labelKey: 'groupSocial' },
  media:  { color: 'red',    labelKey: 'groupMedia' },
  shop:   { color: 'yellow', labelKey: 'groupShop' },
  docs:   { color: 'pink',   labelKey: 'groupDocs' },
  other:  { color: 'grey',   labelKey: 'groupOther' },
}

export const ALL_CATEGORIES: GroupCategory[] = [
  'work', 'dev', 'learn', 'social', 'media', 'shop', 'docs', 'other',
]

export const DEFAULT_POLICIES_ZH = `# 标签页整理策略
- 广告、弹窗、跳转残留、登录中间页：建议关闭
- 搜索结果页、一次性查询/下载确认：建议关闭
- 同一网站只保留最有用的 1 个（优先：当前正在看的 > 固定 > 最近）
- 工作相关（飞书/钉钉/文档/邮箱/会议）尽量保留，并分到「工作」组
- 开发相关（GitHub/文档/StackOverflow）分到「开发」组
- 固定标签页（pinned）与当前正在浏览的标签：不要关闭`

export const DEFAULT_POLICIES_EN = `# Tab Cleanup Policies
- Ads, popups, redirects, intermediate login pages: Recommend closing
- Search results, one-off queries, download confirmations: Recommend closing
- Keep only 1 most useful tab per domain (Priority: currently active > pinned > recent)
- Work-related tabs (Slack/Teams/Docs/Email/Meetings): Keep and group into "Work"
- Development-related tabs (GitHub/Docs/StackOverflow): Group into "Dev"
- Pinned tabs and currently active tab: Never close`

export function getDefaultPolicies(): string {
  try {
    const lang = chrome?.i18n?.getUILanguage?.() || ''
    if (lang && !lang.toLowerCase().startsWith('zh')) {
      return DEFAULT_POLICIES_EN
    }
  } catch {
    // fallback
  }
  return DEFAULT_POLICIES_ZH
}

export const DEFAULT_POLICIES = getDefaultPolicies()

export interface ProviderPreset {
  id: AIProvider
  name: string
  endpoint: string
  defaultModel: string
  models: string[]
  isLockedEndpoint: boolean
  apiKeyPlaceholder: string
  apiKeyPlaceholderEn: string
}

export const PROVIDER_PRESETS: Record<AIProvider, ProviderPreset> = {
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek (深度求索)',
    endpoint: 'https://api.deepseek.com',
    defaultModel: 'deepseek-flash',
    models: ['deepseek-flash', 'deepseek-chat', 'deepseek-reasoner'],
    isLockedEndpoint: true,
    apiKeyPlaceholder: '输入 DeepSeek API Key (sk-...)',
    apiKeyPlaceholderEn: 'Enter DeepSeek API Key (sk-...)',
  },
  qwen: {
    id: 'qwen',
    name: '通义千问 (Qwen)',
    endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-flash',
    models: ['qwen-flash', 'qwen3.8-flash', 'qwen-turbo', 'qwen-plus'],
    isLockedEndpoint: true,
    apiKeyPlaceholder: '输入 DashScope API Key (sk-...)',
    apiKeyPlaceholderEn: 'Enter DashScope API Key (sk-...)',
  },
  kimi: {
    id: 'kimi',
    name: '月之暗面 (Kimi)',
    endpoint: 'https://api.moonshot.cn/v1',
    defaultModel: 'kimi-k2.6',
    models: ['kimi-k2.6', 'moonshot-v1-8k', 'kimi-k3.1-pro'],
    isLockedEndpoint: true,
    apiKeyPlaceholder: '输入 Moonshot API Key (sk-...)',
    apiKeyPlaceholderEn: 'Enter Moonshot API Key (sk-...)',
  },
  zhipu: {
    id: 'zhipu',
    name: '智谱 (GLM)',
    endpoint: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4.5-flash',
    models: ['glm-4.5-flash', 'glm-4-flash', 'glm-5.3-flash', 'glm-4.7'],
    isLockedEndpoint: true,
    apiKeyPlaceholder: '输入智谱 API Key',
    apiKeyPlaceholderEn: 'Enter Zhipu API Key',
  },
  minimax: {
    id: 'minimax',
    name: 'MiniMax',
    endpoint: 'https://api.minimax.io/v1',
    defaultModel: 'MiniMax-M3.1-Flash',
    models: ['MiniMax-M3.1-Flash', 'MiniMax-M4', 'MiniMax-M3'],
    isLockedEndpoint: false,
    apiKeyPlaceholder: '输入 MiniMax API Key（国内版可将地址改为 api.minimaxi.com/v1）',
    apiKeyPlaceholderEn: 'Enter MiniMax API Key',
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    endpoint: 'https://api.openai.com/v1',
    defaultModel: 'gpt-6-luna',
    models: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-4o-mini', 'gpt-4o'],
    isLockedEndpoint: true,
    apiKeyPlaceholder: '输入 OpenAI API Key (sk-...)',
    apiKeyPlaceholderEn: 'Enter OpenAI API Key (sk-...)',
  },
  claude: {
    id: 'claude',
    name: 'Claude',
    endpoint: 'https://api.anthropic.com',
    defaultModel: 'claude-haiku-5-5',
    models: ['claude-haiku-5-5', 'claude-sonnet-5-5'],
    isLockedEndpoint: true,
    apiKeyPlaceholder: '输入 Anthropic API Key (sk-ant-...)',
    apiKeyPlaceholderEn: 'Enter Anthropic API Key (sk-ant-...)',
  },
  gemini: {
    id: 'gemini',
    name: 'Gemini',
    endpoint: 'https://generativelanguage.googleapis.com',
    defaultModel: 'gemini-3.8-flash',
    models: ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-2.0-flash'],
    isLockedEndpoint: true,
    apiKeyPlaceholder: '输入 Google Gemini API Key (AIza...)',
    apiKeyPlaceholderEn: 'Enter Google Gemini API Key (AIza...)',
  },
  opencode: {
    id: 'opencode',
    name: 'OpenCode (Zen)',
    endpoint: 'https://opencode.ai/zen/v1',
    defaultModel: 'deepseek-v4.1-flash-free',
    models: ['deepseek-v4.1-flash-free', 'glm-5.3-flash-free', 'mimo-v2.6-flash-free', 'big-pickle'],
    isLockedEndpoint: false,
    apiKeyPlaceholder: '输入 OpenCode Zen API Key',
    apiKeyPlaceholderEn: 'Enter OpenCode Zen API Key',
  },
  custom: {
    id: 'custom',
    name: '自定义 (本地模型 / 兼容接口)',
    endpoint: 'http://localhost:11434/v1',
    defaultModel: 'qwen2.5:7b',
    models: ['qwen2.5:7b', 'llama3:8b'],
    isLockedEndpoint: false,
    apiKeyPlaceholder: '无需密钥时可留空（如 Ollama / vLLM）',
    apiKeyPlaceholderEn: 'Optional for local models (e.g. Ollama / vLLM)',
  },
}

export const DEFAULT_CUSTOM_AI = {
  endpoint: 'http://localhost:11434/v1',
  model: 'qwen2.5:7b',
} as const

/** Retained alias for backwards compatibility */
export const LOCAL_QWEN = DEFAULT_CUSTOM_AI

export const DEFAULT_SETTINGS: ExtensionSettings = {
  ai: {
    enabled: true,
    provider: 'deepseek',
    apiKey: '',
    endpoint: PROVIDER_PRESETS.deepseek.endpoint,
    model: PROVIDER_PRESETS.deepseek.defaultModel,
  },
  policies: DEFAULT_POLICIES,
  language: 'auto',
  groupOnStartup: false,
  groupIndicatorStyle: 'header',
  theme: 'system',
}

export const STORAGE_KEYS = {
  SETTINGS: 'settings',
  LAST_CLOSED_BATCH: 'lastClosedBatch',
} as const
