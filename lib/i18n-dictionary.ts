import 'server-only';
import fs from 'node:fs';
import path from 'node:path';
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

function flattenKeyList(tree: unknown, prefix = '', out: string[] = []): string[] {
  if (tree && typeof tree === 'object' && !Array.isArray(tree)) {
    for (const [key, value] of Object.entries(tree as Record<string, unknown>)) {
      const next = prefix ? `${prefix}.${key}` : key;
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        flattenKeyList(value, next, out);
      } else {
        out.push(next);
      }
    }
  }
  return out;
}

function hasMessage(tree: MessageTree, key: string): boolean {
  let node: unknown = tree;
  for (const part of key.split('.')) {
    if (!node || typeof node !== 'object') return false;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === 'string' && node.trim() !== '';
}

/** UI dictionary coverage relative to en.json (files under lib/locales/<code>.json). */
export function getUiDictionaryCoverage(code: string): {
  translated: number;
  total: number;
} {
  const keys = flattenKeyList(en as unknown as MessageTree);
  let dict: MessageTree | null = DICTIONARIES[code] ?? null;
  if (!dict && /^[a-zA-Z0-9-]+$/.test(code)) {
    try {
      const file = path.join(process.cwd(), 'lib', 'locales', `${code}.json`);
      if (fs.existsSync(file)) {
        dict = JSON.parse(fs.readFileSync(file, 'utf8')) as MessageTree;
      }
    } catch {
      dict = null;
    }
  }
  if (!dict) return { translated: 0, total: keys.length };
  const tree = dict;
  return {
    translated: keys.filter((key) => hasMessage(tree, key)).length,
    total: keys.length
  };
}
