// Context windows for the checker at /tools/context-window. Each figure is from the maker's own
// documentation (source), checked on the date below. Update both when models change: the page
// says when it was checked, and lists every source.

export interface ContextWindow {
  name: string;
  vendor: string;
  /** The context window in tokens, as the maker states it. */
  context: number;
  /** The most input the model accepts, when the maker states a lower limit than the window. */
  maxInput?: number;
  note?: string;
  source: string;
}

export const CONTEXT_WINDOWS_CHECKED = "2026-12-16";

const OPENAI = "https://developers.openai.com/api/docs/models";
const CLAUDE = "https://platform.claude.com/docs/en/about-claude/models/overview";
const GEMINI = "https://aistudio.google.com/docs/models";
const GROK = "https://docs.grok.com/docs/models";

export const CONTEXT_WINDOWS: ContextWindow[] = [
  // Chat apps give each plan less than the API, and these are what most people hit first.
  { name: "ChatGPT Free (Instant)", vendor: "ChatGPT app", context: 27_000, source: "https://chatgpt.com/pricing" },
  { name: "ChatGPT Plus or Go (Instant)", vendor: "ChatGPT app", context: 54_000, source: "https://chatgpt.com/pricing" },
  { name: "ChatGPT Plus or Go (Reasoning)", vendor: "ChatGPT app", context: 256_000, source: "https://chatgpt.com/pricing" },
  { name: "ChatGPT Pro (Instant)", vendor: "ChatGPT app", context: 128_000, source: "https://chatgpt.com/pricing" },
  { name: "ChatGPT Pro (Reasoning)", vendor: "ChatGPT app", context: 400_000, source: "https://chatgpt.com/pricing" },
  { name: "Claude paid plans (Opus, Sonnet, Haiku 5.5, Fable 5.2)", vendor: "Claude app", context: 1_000_000, source: "https://support.claude.com/en/articles/8606394-how-large-is-the-context-window-on-paid-claude-plans" },
  { name: "Claude paid plans (Opus 4.6 to 4.8)", vendor: "Claude app", context: 500_000, source: "https://support.claude.com/en/articles/8606394-how-large-is-the-context-window-on-paid-claude-plans" },
  { name: "Gemini app, no AI plan", vendor: "Gemini app", context: 32_000, source: "https://support.google.com/gemini/answer/16275805" },
  { name: "Gemini app, Google AI Plus", vendor: "Gemini app", context: 128_000, source: "https://support.google.com/gemini/answer/16275805" },
  { name: "Gemini app, Google AI Pro or Ultra", vendor: "Gemini app", context: 1_000_000, source: "https://support.google.com/gemini/answer/16275805" },

  // Models in their own APIs.
  { name: "GPT-6.3 Astra", vendor: "OpenAI", context: 1_050_000, maxInput: 922_000, note: "Input up to 922K", source: `${OPENAI}/gpt-6.3-astra` },
  { name: "GPT-6.2 Sol", vendor: "OpenAI", context: 1_050_000, maxInput: 922_000, note: "Input up to 922K", source: `${OPENAI}/gpt-6.2-sol` },
  { name: "GPT-6 Luna", vendor: "OpenAI", context: 1_050_000, maxInput: 922_000, note: "Input up to 922K", source: `${OPENAI}/gpt-6-luna` },
  { name: "GPT-5.5", vendor: "OpenAI", context: 1_050_000, source: `${OPENAI}/gpt-5.5` },
  { name: "gpt-oss-120b", vendor: "OpenAI (open weights)", context: 131_072, source: `${OPENAI}/gpt-oss-120b` },
  { name: "Claude Fable 5.2", vendor: "Anthropic", context: 1_000_000, source: CLAUDE },
  { name: "Claude Opus 5.5", vendor: "Anthropic", context: 1_000_000, source: CLAUDE },
  { name: "Claude Sonnet 5.5", vendor: "Anthropic", context: 1_000_000, source: CLAUDE },
  { name: "Claude Haiku 5.5", vendor: "Anthropic", context: 1_000_000, source: CLAUDE },
  { name: "Claude Opus 4.6, 4.7 and 4.8", vendor: "Anthropic", context: 1_000_000, source: CLAUDE },
  { name: "Claude Opus 4.5", vendor: "Anthropic", context: 200_000, source: CLAUDE },
  { name: "Claude Haiku 4.5", vendor: "Anthropic", context: 200_000, source: CLAUDE },
  { name: "Gemini 4 Carbon", vendor: "Google", context: 1_048_576, note: "Shared by input and output", source: `${GEMINI}/gemini-4-carbon` },
  { name: "Gemini 4 Neon", vendor: "Google", context: 1_048_576, note: "Shared by input and output", source: `${GEMINI}/gemini-4-neon` },
  { name: "Gemini 3.8 Flash", vendor: "Google", context: 1_048_576, source: `${GEMINI}/gemini-3.8-flash` },
  { name: "Grok 4.7", vendor: "xAI", context: 500_000, source: GROK },
  { name: "Grok 4.5 and 4.6", vendor: "xAI", context: 500_000, source: GROK },
  { name: "Grok 4.3", vendor: "xAI", context: 1_000_000, source: GROK },
  { name: "DeepSeek V4-Pro", vendor: "DeepSeek", context: 1_000_000, source: "https://api-docs.deepseek.com/quick_start/pricing" },
  { name: "Kimi K3", vendor: "Moonshot", context: 1_000_000, source: "https://platform.kimi.ai/docs/guide/kimi-k3-quickstart.md" },
  { name: "Qwen4-Max", vendor: "Alibaba", context: 1_000_000, maxInput: 991_808, note: "Input up to 991,808", source: "https://www.alibabacloud.com/help/en/model-studio/qwen4-max.md" },
  { name: "Mistral Large 4", vendor: "Mistral", context: 1_000_000, source: "https://docs.mistral.ai/models/mistral-large-4-0" },
  { name: "Mistral Small 4", vendor: "Mistral", context: 256_000, source: "https://docs.mistral.ai/models/mistral-small-4-0-26-03" },
  { name: "Llama 4 Scout", vendor: "Meta (open weights)", context: 10_000_000, source: "https://github.com/meta-llama/llama-models/blob/main/models/llama4/MODEL_CARD.md" },
  { name: "Llama 4 Maverick", vendor: "Meta (open weights)", context: 1_000_000, source: "https://github.com/meta-llama/llama-models/blob/main/models/llama4/MODEL_CARD.md" }
];
