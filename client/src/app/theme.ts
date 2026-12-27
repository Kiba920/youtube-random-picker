export const darkThemeStorageKey = 'picker-dark';

export function readDarkTheme(): boolean {
  return localStorage.getItem(darkThemeStorageKey) !== 'false';
}
