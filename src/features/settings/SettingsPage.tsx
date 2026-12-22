/** Everything that is not needed daily: one list of links plus panel options. */

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Select';
import {
  IconChevronDown,
  IconSidebarAuthFiles,
  IconSidebarConfig,
  IconSidebarOauth,
  IconSidebarPlugins,
  IconSidebarProviders,
  IconSidebarQuickStart,
  IconSidebarQuota,
  IconSidebarStore,
  IconSidebarSystem,
} from '@/components/ui/icons';
import { AUTH_FILES_CHANGED_EVENT } from '@/features/authFiles/authFilesEvents';
import {
  collectPluginResourceEntries,
  PLUGIN_RESOURCES_REFRESH_EVENT,
  resolvePluginAssetURL,
  type PluginResourceEntry,
} from '@/features/plugins/pluginResources';
import { APIKEY_FUN_DISPLAY_NAME, hasApiKeyFunConfig } from '@/features/providers/sponsor';
import { authFilesApi, pluginsApi } from '@/services/api';
import { useAuthStore, useConfigStore, useLanguageStore, useThemeStore } from '@/stores';
import type { Theme } from '@/types';
import { LANGUAGE_LABEL_KEYS, LANGUAGE_ORDER } from '@/utils/constants';
import styles from './SettingsPage.module.scss';

const THEMES: readonly Theme[] = ['auto', 'light', 'dark'];
const ICON_SIZE = 19;

interface SettingsLink {
  path: string;
  label: string;
  hint?: string;
  value?: ReactNode;
  icon: ReactNode;
}

function PluginIcon({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  return src && !failed ? (
    <img src={src} alt="" onError={() => setFailed(true)} />
  ) : (
    <IconSidebarPlugins size={ICON_SIZE} />
  );
}

function LinkGroup({ title, links }: { title: string; links: SettingsLink[] }) {
  return (
    <section className={styles.group} aria-label={title}>
      <h2 className={styles.groupTitle}>{title}</h2>
      <ul className={styles.card}>
        {links.map((link) => (
          <li key={link.path}>
            <Link to={link.path} className={styles.item}>
              <span className={styles.icon} aria-hidden="true">
                {link.icon}
              </span>
              <span className={styles.text}>
                <span className={styles.label}>{link.label}</span>
                {link.hint && <span className={styles.hint}>{link.hint}</span>}
              </span>
              {link.value !== undefined && <span className={styles.value}>{link.value}</span>}
              <IconChevronDown size={16} className={styles.chevron} aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function SettingsPage() {
  const { t } = useTranslation();
  const connected = useAuthStore((state) => state.connectionStatus === 'connected');
  const apiBase = useAuthStore((state) => state.apiBase);
  const serverVersion = useAuthStore((state) => state.serverVersion);
  const supportsPlugin = useAuthStore((state) => state.supportsPlugin);
  const logout = useAuthStore((state) => state.logout);
  const config = useConfigStore((state) => state.config);
  const theme = useThemeStore((state) => state.theme);
  const setTheme = useThemeStore((state) => state.setTheme);
  const language = useLanguageStore((state) => state.language);
  const setLanguage = useLanguageStore((state) => state.setLanguage);

  const [accountCount, setAccountCount] = useState<number | null>(null);
  const [pluginPages, setPluginPages] = useState<PluginResourceEntry[]>([]);

  const loadAccountCount = useCallback(
    async (isCurrent: () => boolean) => {
      const count = connected
        ? await authFilesApi
            .list()
            .then(({ files }) => files.length)
            .catch(() => null)
        : null;
      if (isCurrent()) setAccountCount(count);
    },
    [connected]
  );
  const loadPluginPages = useCallback(
    async (isCurrent: () => boolean) => {
      const pages =
        connected && supportsPlugin
          ? await pluginsApi
              .list()
              .then(({ plugins }) => collectPluginResourceEntries(plugins))
              .catch(() => [])
          : [];
      if (isCurrent()) setPluginPages(pages);
    },
    [connected, supportsPlugin]
  );

  // `apiBase`: a switch to another server must not keep the old one's numbers.
  useEffect(() => {
    let active = true;
    const isCurrent = () => active;
    const reloadAccounts = () => void loadAccountCount(isCurrent);
    const reloadPlugins = () => void loadPluginPages(isCurrent);
    reloadAccounts();
    reloadPlugins();
    window.addEventListener(AUTH_FILES_CHANGED_EVENT, reloadAccounts);
    window.addEventListener(PLUGIN_RESOURCES_REFRESH_EVENT, reloadPlugins);
    return () => {
      active = false;
      window.removeEventListener(AUTH_FILES_CHANGED_EVENT, reloadAccounts);
      window.removeEventListener(PLUGIN_RESOURCES_REFRESH_EVENT, reloadPlugins);
    };
  }, [apiBase, loadAccountCount, loadPluginPages]);

  const accountLinks: SettingsLink[] = [
    {
      path: '/auth-files',
      label: t('nav.auth_files'),
      hint: t('nav_meta.auth_files'),
      value: accountCount ?? undefined,
      icon: <IconSidebarAuthFiles size={ICON_SIZE} />,
    },
    {
      path: '/oauth',
      label: t('nav.oauth'),
      hint: t('nav_meta.oauth'),
      icon: <IconSidebarOauth size={ICON_SIZE} />,
    },
    {
      path: '/quota',
      label: t('nav.quota_management'),
      hint: t('nav_meta.quota_management'),
      icon: <IconSidebarQuota size={ICON_SIZE} />,
    },
    {
      path: '/ai-providers',
      label: t('nav.ai_providers'),
      hint: t('nav_meta.ai_providers'),
      icon: <IconSidebarProviders size={ICON_SIZE} />,
    },
    {
      path: '/quick-start',
      label: hasApiKeyFunConfig(config) ? APIKEY_FUN_DISPLAY_NAME : t('nav.quick_start'),
      hint: t('nav_meta.quick_start'),
      icon: <IconSidebarQuickStart size={ICON_SIZE} />,
    },
  ];

  const serverLinks: SettingsLink[] = [
    {
      path: '/config',
      label: t('nav.config_management'),
      hint: t('nav_meta.config_management'),
      icon: <IconSidebarConfig size={ICON_SIZE} />,
    },
    ...(supportsPlugin
      ? [
          {
            path: '/plugins',
            label: t('nav.plugins'),
            hint: t('nav_meta.plugins'),
            icon: <IconSidebarPlugins size={ICON_SIZE} />,
          },
          {
            path: '/plugin-store',
            label: t('nav.plugin_store'),
            hint: t('nav_meta.plugin_store'),
            icon: <IconSidebarStore size={ICON_SIZE} />,
          },
        ]
      : []),
    {
      path: '/system',
      label: t('nav.system_info'),
      hint: t('nav_meta.system_info'),
      value: serverVersion ? `v${serverVersion.trim().replace(/^v+/i, '')}` : undefined,
      icon: <IconSidebarSystem size={ICON_SIZE} />,
    },
  ];

  return (
    <div className={styles.page}>
      <h1 className={styles.title}>{t('nav.settings')}</h1>
      <div className={styles.groups}>
        <LinkGroup title={t('settings.accounts')} links={accountLinks} />
        <LinkGroup title={t('settings.server')} links={serverLinks} />
        {pluginPages.length > 0 && (
          <LinkGroup
            title={t('settings.plugin_pages')}
            links={pluginPages.map((page) => ({
              path: page.route,
              label: page.label,
              // Several plugins may call their page the same.
              hint: [page.pluginTitle, page.description]
                .filter(
                  (text, index, all) => text && text !== page.label && all.indexOf(text) === index
                )
                .join(' · '),
              icon: <PluginIcon src={resolvePluginAssetURL(page.pluginLogo, apiBase)} />,
            }))}
          />
        )}
        <section className={styles.group} aria-label={t('settings.panel')}>
          <h2 className={styles.groupTitle}>{t('settings.panel')}</h2>
          <div className={styles.card}>
            <div className={styles.option}>
              <span className={styles.label}>{t('theme.switch')}</span>
              <Select
                value={theme}
                options={THEMES.map((value) => ({ value, label: t(`theme.${value}`) }))}
                onChange={(value) => setTheme(value as Theme)}
                ariaLabel={t('theme.switch')}
                fullWidth={false}
                className={styles.select}
              />
            </div>
            <div className={styles.option}>
              <span className={styles.label}>{t('language.switch')}</span>
              <Select
                value={language}
                options={LANGUAGE_ORDER.map((value) => ({
                  value,
                  label: t(LANGUAGE_LABEL_KEYS[value]),
                }))}
                onChange={setLanguage}
                ariaLabel={t('language.switch')}
                fullWidth={false}
                className={styles.select}
              />
            </div>
            <div className={styles.option}>
              <span className={styles.label}>{t('settings.session')}</span>
              <Button variant="secondary" size="sm" onClick={logout}>
                {t('header.logout')}
              </Button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
