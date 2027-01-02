import type { Thread } from '../shared/types.ts';

type Setting = Thread['browser'];

export const BROWSER: Record<Setting, string> = {
  off: 'Off',
  local: 'Local only',
  any: 'Any website',
};
export const BROWSER_ABOUT: Record<Setting, string> = {
  off: 'No browser.',
  local: 'Opens only apps running in the sandbox.',
  any: 'Opens any public website.',
};
export const SETTINGS = Object.entries(BROWSER) as [Setting, string][];

const KEY = 'frencrew-browser';

// What a new conversation starts with. A browser may refuse a site its storage: then it is Local only.
export function defaultBrowser(): Setting {
  try {
    const kept = localStorage.getItem(KEY);
    return kept === 'off' || kept === 'any' ? kept : 'local';
  } catch {
    return 'local';
  }
}
export function setDefaultBrowser(setting: Setting) {
  try {
    localStorage.setItem(KEY, setting);
  } catch {}
}
