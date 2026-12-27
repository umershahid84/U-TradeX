import { loadChartStyle, saveChartStyle } from './chartStyle';

// How the whole app looks: dark or light, and the text size. Applied to <html>, saved in the browser.
export type UiTheme = 'dark' | 'light';
export type UiText = 'normal' | 'large' | 'xlarge';
export interface UiSettings {
  theme: UiTheme;
  text: UiText;
}

export const TEXT_SIZES: { id: UiText; label: string; scale: number }[] = [
  { id: 'normal', label: 'Normal', scale: 1 },
  { id: 'large', label: 'Large', scale: 1.1 },
  { id: 'xlarge', label: 'Largest', scale: 1.2 },
];

const KEY = 'uiSettings';
/** Sent on window when the theme changes, so the chart can follow */
export const THEME_EVENT = 'ui-theme';

export const loadUi = (): UiSettings => {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    return { theme: s?.theme === 'light' ? 'light' : 'dark', text: TEXT_SIZES.some((t) => t.id === s?.text) ? s.text : 'normal' };
  } catch {
    return { theme: 'dark', text: 'normal' };
  }
};

export const applyUi = (s: UiSettings) => {
  const root = document.documentElement;
  root.dataset.theme = s.theme;
  root.style.setProperty('--fs', String(TEXT_SIZES.find((t) => t.id === s.text)?.scale ?? 1));
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', s.theme === 'light' ? '#ffffff' : '#0a0d12');
};

export const saveUi = (s: UiSettings) => {
  const themeChanged = loadUi().theme !== s.theme;
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable */
  }
  applyUi(s);
  if (themeChanged) {
    // the chart background follows the app; it can still be set on its own from the Style button afterwards
    saveChartStyle({ ...loadChartStyle(), theme: s.theme });
    window.dispatchEvent(new CustomEvent(THEME_EVENT, { detail: s.theme }));
  }
};
