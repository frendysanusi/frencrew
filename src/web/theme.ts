import { create } from 'zustand';

export type Theme = 'system' | 'light' | 'dark';
// Also read by the script in index.html, which sets the theme before the first paint.
const KEY = 'frencrew-theme';
const system = matchMedia('(prefers-color-scheme: dark)');

// A browser may refuse a site its storage. The theme then lasts until the page is closed.
const saved = (): Theme => {
  try {
    const theme = localStorage.getItem(KEY);
    return theme === 'light' || theme === 'dark' ? theme : 'system';
  } catch {
    return 'system';
  }
};
const shownFor = (theme: Theme) => (theme === 'system' ? (system.matches ? 'dark' : 'light') : theme);

// `theme` is what was chosen, `shown` what that comes to on this computer now.
export const useTheme = create<{ theme: Theme; shown: 'light' | 'dark'; setTheme: (theme: Theme) => void }>(
  (set) => ({
    theme: saved(),
    shown: shownFor(saved()),
    setTheme(theme) {
      try {
        if (theme === 'system') localStorage.removeItem(KEY);
        else localStorage.setItem(KEY, theme);
      } catch {}
      set({ theme, shown: shownFor(theme) });
    },
  }),
);

useTheme.subscribe(({ shown }) => {
  document.documentElement.dataset.theme = shown;
});
system.addEventListener('change', () => useTheme.setState(({ theme }) => ({ shown: shownFor(theme) })));
