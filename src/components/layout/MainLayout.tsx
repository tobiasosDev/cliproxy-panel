import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { PageTransition } from '@/components/common/PageTransition';
import {
  IconChevronLeft,
  IconRefreshCw,
  IconSidebarConfig,
  IconSidebarDashboard,
  IconSidebarLogs,
} from '@/components/ui/icons';
import { triggerHeaderRefresh } from '@/hooks/useHeaderRefresh';
import { MainRoutes } from '@/router/MainRoutes';
import { useConfigStore, useNotificationStore } from '@/stores';
import { getSidebarShortcutLabel, isSidebarToggleShortcut } from '@/utils/sidebarShortcut';

const BRAND = 'CLI Proxy';

const NAV_ITEMS = [
  { path: '/', labelKey: 'nav.dashboard', Icon: IconSidebarDashboard },
  { path: '/logs', labelKey: 'nav.requests', Icon: IconSidebarLogs },
  { path: '/settings', labelKey: 'nav.settings', Icon: IconSidebarConfig },
] as const;

type NavPath = (typeof NAV_ITEMS)[number]['path'];

/** Pages reached through the settings, in the order they are listed there. */
const SETTINGS_PAGES = [
  '/auth-files',
  '/oauth',
  '/quota',
  '/ai-providers',
  '/quick-start',
  '/config',
  '/plugins',
  '/plugin-store',
  '/system',
  '/plugin-pages',
];
const ROUTE_ORDER = [...NAV_ITEMS.map((item) => item.path), ...SETTINGS_PAGES];

/** Viewports where the sidebar starts collapsed to its icon rail. */
const COMPACT_SIDEBAR_QUERY = '(max-width: 1100px)';

const normalizePath = (pathname: string): string => {
  const trimmed = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  return trimmed === '/dashboard' ? '/' : trimmed;
};

const isAuthFilesPath = (path: string) => path === '/auth-files' || path.startsWith('/auth-files/');

/** Position for the direction of the page transition; nested pages follow their parent. */
const getRouteOrder = (pathname: string): number | null => {
  const path = normalizePath(pathname);
  if (path.startsWith('/auth-files/')) {
    const nested = path.startsWith('/auth-files/oauth-model-alias') ? 0.2 : 0.1;
    return ROUTE_ORDER.indexOf('/auth-files') + nested;
  }
  const index = ROUTE_ORDER.findIndex(
    (route) => path === route || (route !== '/' && path.startsWith(`${route}/`))
  );
  return index === -1 ? null : index;
};

const getTransitionVariant = (from: string, to: string) =>
  isAuthFilesPath(normalizePath(from)) && isAuthFilesPath(normalizePath(to)) ? 'ios' : 'vertical';

const activeNavPath = (path: string): NavPath =>
  path === '/' || path === '/logs' ? path : '/settings';

export function MainLayout() {
  const { t } = useTranslation();
  const showNotification = useNotificationStore((state) => state.showNotification);
  const location = useLocation();

  const fetchConfig = useConfigStore((state) => state.fetchConfig);
  const clearCache = useConfigStore((state) => state.clearCache);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(COMPACT_SIDEBAR_QUERY).matches
  );
  const [refreshing, setRefreshing] = useState(false);
  const contentRef = useRef<HTMLDivElement | null>(null);

  const path = normalizePath(location.pathname);
  const activePath = activeNavPath(path);
  const isLogsPage = path === '/logs';
  const isPluginResourcePage = path.startsWith('/plugin-pages');
  // The editors under /auth-files bring their own back button.
  const showSubpageBar =
    activePath === '/settings' && path !== '/settings' && !path.startsWith('/auth-files/');

  // Keep the content center available to bottom overlays that align with the main area.
  useLayoutEffect(() => {
    const updateContentCenter = () => {
      const el = contentRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      document.documentElement.style.setProperty('--content-center-x', `${centerX}px`);
    };

    updateContentCenter();

    const resizeObserver =
      typeof ResizeObserver !== 'undefined' && contentRef.current
        ? new ResizeObserver(updateContentCenter)
        : null;

    if (resizeObserver && contentRef.current) {
      resizeObserver.observe(contentRef.current);
    }

    window.addEventListener('resize', updateContentCenter);

    return () => {
      if (resizeObserver) {
        resizeObserver.disconnect();
      }
      window.removeEventListener('resize', updateContentCenter);
      document.documentElement.style.removeProperty('--content-center-x');
    };
  }, []);

  useEffect(() => {
    fetchConfig().catch(() => {
      // Ignore the initial failure; the login flow shows the user-facing prompt.
    });
  }, [fetchConfig]);

  const refreshPage = useCallback(async () => {
    setRefreshing(true);
    clearCache();
    const results = await Promise.allSettled([fetchConfig(true), triggerHeaderRefresh()]);
    setRefreshing(false);
    const rejected = results.find((result) => result.status === 'rejected');
    if (!rejected) {
      showNotification(t('notification.data_refreshed'), 'success');
      return;
    }
    const { reason } = rejected as PromiseRejectedResult;
    const message =
      typeof reason === 'string' ? reason : reason instanceof Error ? reason.message : '';
    showNotification(
      `${t('notification.refresh_failed')}${message ? `: ${message}` : ''}`,
      'error'
    );
  }, [clearCache, fetchConfig, showNotification, t]);

  const shortcutText = useMemo(() => {
    const { userAgentData } = navigator as unknown as { userAgentData?: { platform?: string } };
    const platform = userAgentData?.platform || navigator.platform || navigator.userAgent || '';
    return getSidebarShortcutLabel(/(Mac|iPhone|iPod|iPad)/i.test(platform));
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isSidebarToggleShortcut(event)) {
        event.preventDefault();
        setSidebarCollapsed((prev) => !prev);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const toggleLabel = `${sidebarCollapsed ? t('sidebar.expand') : t('sidebar.collapse')} (${shortcutText})`;

  const renderNav = (className: string) => (
    <nav className={className} aria-label={t('sidebar.navigation')}>
      {NAV_ITEMS.map(({ path: itemPath, labelKey, Icon }) => {
        const label = t(labelKey);
        const active = itemPath === activePath;
        return (
          <Link
            key={itemPath}
            to={itemPath}
            className={`nav-item ${active ? 'active' : ''}`}
            aria-current={active ? 'page' : undefined}
            title={label}
          >
            <Icon size={19} aria-hidden="true" />
            <span className="nav-label">{label}</span>
          </Link>
        );
      })}
    </nav>
  );

  return (
    <div className={`app-shell ${sidebarCollapsed ? 'sidebar-is-collapsed' : ''}`}>
      <aside className="sidebar">
        <div className="sidebar-brand">{BRAND}</div>
        {renderNav('sidebar-nav')}
        <button
          type="button"
          className="sidebar-toggle"
          onClick={() => setSidebarCollapsed((prev) => !prev)}
          aria-label={toggleLabel}
          aria-expanded={!sidebarCollapsed}
          title={toggleLabel}
        >
          <IconChevronLeft size={18} aria-hidden="true" />
        </button>
      </aside>

      <div
        className={`content${isLogsPage ? ' content-logs' : ''}${
          isPluginResourcePage ? ' content-plugin-resource' : ''
        }`}
        ref={contentRef}
      >
        {showSubpageBar && (
          <div className="subpage-bar">
            <Link to="/settings" className="subpage-back">
              <IconChevronLeft size={18} aria-hidden="true" />
              {t('nav.settings')}
            </Link>
            <button
              type="button"
              className="subpage-refresh"
              onClick={() => void refreshPage()}
              disabled={refreshing}
              aria-label={t('header.refresh_all')}
              title={t('header.refresh_all')}
            >
              <IconRefreshCw size={17} aria-hidden="true" />
            </button>
          </div>
        )}
        <main
          className={`main-content${isLogsPage ? ' main-content-logs' : ''}${
            isPluginResourcePage ? ' main-content-plugin-resource' : ''
          }`}
        >
          <PageTransition
            render={(renderLocation) => <MainRoutes location={renderLocation} />}
            getRouteOrder={getRouteOrder}
            getTransitionVariant={getTransitionVariant}
            scrollContainerRef={contentRef}
          />
        </main>
      </div>

      {renderNav('tab-bar')}
    </div>
  );
}
