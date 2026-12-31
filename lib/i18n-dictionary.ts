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
// en/zh 静态登记；其它语言直接读取 lib/locales/<code>.json，新增语言字典无需改代码。
const DICTIONARIES: Record<string, MessageTree> = {
  en: en as unknown as MessageTree,
  zh: zh as unknown as MessageTree
};

const LOCALE_FILE_PATTERN = /^[a-zA-Z0-9-]+$/;
const fileCache = new Map<string, { mtimeMs: number; data: MessageTree }>();

export type Translator = (key: string, fallback?: string) => string;

function loadDictionaryFromDisk(code: string): MessageTree | null {
  if (!LOCALE_FILE_PATTERN.test(code)) return null;
  try {
    const file = path.join(process.cwd(), 'lib', 'locales', `${code}.json`);
    const stat = fs.statSync(file);
    const cached = fileCache.get(code);
    if (cached && cached.mtimeMs === stat.mtimeMs) return cached.data;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const data = parsed as MessageTree;
    fileCache.set(code, { mtimeMs: stat.mtimeMs, data });
    return data;
  } catch {
    return null;
  }
}

/** Resolve a locale dictionary: built-in import first, then lib/locales/<code>.json on disk. */
export function getDictionary(code: string): MessageTree | null {
  return DICTIONARIES[code] ?? loadDictionaryFromDisk(code);
}

/** Merge the locale's messages with its fallback chain so missing keys fall back to default language. */
export async function getMessagesForLocale(locale: Locale): Promise<MessageTree> {
  const chain = await getFallbackChain(locale);
  let merged: MessageTree = {};
  // chain is [locale, fallback, default]; apply from lowest priority to highest
  for (const code of [...chain].reverse()) {
    const dict = getDictionary(code);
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
  const tree = getDictionary(code);
  if (!tree) return { translated: 0, total: keys.length };
  return {
    translated: keys.filter((key) => hasMessage(tree, key)).length,
    total: keys.length
  };
}
