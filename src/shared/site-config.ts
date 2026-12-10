import type { SiteSettings } from './types'

/**
 * Default site settings (design §15.6).
 *
 * The D1 `settings` row stores only the administrator's overrides; reads merge
 * those overrides over this object. Deleting the row restores these defaults.
 *
 * This module is shared by the Worker and the Vue client, so it must stay free
 * of runtime dependencies beyond plain data.
 */
export const defaultSiteSettings: SiteSettings = {
  title: 'CFiles',
  logo: { light: '', dark: '' },
  footer: '',
  background: { light: '', dark: '' },
  theme: {
    light: { primary: '#4f46e5', secondary: '#7c3aed' },
    dark: { primary: '#818cf8', secondary: '#a78bfa' },
  },
  defaultTheme: 'system',
  glassmorphism: { appbar: 0, filelist: 0, preview: 0 },
  pageSize: 100,
  preferPreview: false,
  externalViewer: false,
  tokenTtlHours: 24,
  uploadThresholdMiB: 100,
  maxFileSizeGiB: 10,
  zipMemoryLimitMiB: 200,
  analyticsRetentionDays: 7,
  // 目录说明：内容在后台按目录维护，这里只控制是否渲染。
  readme: {
    enabled: true,
  },
}
