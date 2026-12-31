import 'server-only';
import en from './locales/en.json';
import zh from './locales/zh.json';
import {
  deepMergeMessages,
  lookupMessage,
  type Locale,
  type MessageTree
} from './i18n';
import { getFallbackChain } from './i18n-registry';

// 界面静态字典：以文件为版本化基线（可交给翻译工具批量翻译）。
// 新增语言：在 lib/locales/<code>.json 增加文件，并在此登记 loader/import。
const DICTIONARIES: Record<string, MessageTree> = {
  en: en as unknown as MessageTree,
  zh: zh as unknown as MessageTree
};

export type Translator = (key: string, fallback?: string) => string;

export function getDictionary(code: string): MessageTree | null {
  return DICTIONARIES[code] ?? null;
}

/** Merge the locale's messages with its fallback chain so missing keys fall back to default language. */
export async function getMessagesForLocale(locale: Locale): Promise<MessageTree> {
  const chain = await getFallbackChain(locale);
  let merged: MessageTree = {};
  // chain is [locale, fallback, default]; apply from lowest priority to highest
  for (const code of [...chain].reverse()) {
    const dict = DICTIONARIES[code];
    if (dict) merged = deepMergeMessages(merged, dict);
  }
  return merged;
}

export async function getTranslator(locale: Locale): Promise<Translator> {
  const messages = await getMessagesForLocale(locale);
  return (key, fallback) => lookupMessage(messages, key, fallback);
}
