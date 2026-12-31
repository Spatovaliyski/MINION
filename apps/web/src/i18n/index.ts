import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

// One file per namespace of keys: en/lead.ts holds `lead.*`. A new page adds its own file,
// so no shared list has to be edited.
const files = import.meta.glob<{ default: object }>('./en/*.ts', { eager: true });
const translation = Object.fromEntries(Object.entries(files).map(([path, file]) => [path.slice('./en/'.length, -'.ts'.length), file.default]));

void i18n.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  resources: { en: { translation } },
  // React escapes what it renders.
  interpolation: { escapeValue: false },
  initAsync: false,
});

export { i18n };
