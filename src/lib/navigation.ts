export type NavIconName =
  | 'layout-dashboard'
  | 'send'
  | 'calendar'
  | 'inbox'
  | 'bar-chart-3'
  | 'folder-open'
  | 'link-2'
  | 'history'
  | 'terminal'
  | 'settings';

export interface NavItem {
  label: string;
  href: string;
  icon: NavIconName;
  phase: number;
}

export const DASHBOARD_NAV_ITEMS: readonly NavItem[] = [
  { label: 'Dashboard', href: '/', icon: 'layout-dashboard', phase: 1 },
  { label: 'Content Scheduler', href: '/scheduler', icon: 'send', phase: 3 },
  { label: 'Content Calendar', href: '/calendar', icon: 'calendar', phase: 3 },
  { label: 'Unified Inbox', href: '/inbox', icon: 'inbox', phase: 5 },
  { label: 'Insights & Analytics', href: '/insights', icon: 'bar-chart-3', phase: 6 },
  { label: 'Media Library', href: '/media', icon: 'folder-open', phase: 2 },
  { label: 'Connected Accounts', href: '/accounts', icon: 'link-2', phase: 1 },
  { label: 'Publishing History', href: '/history', icon: 'history', phase: 3 },
  { label: 'Automation Logs', href: '/logs', icon: 'terminal', phase: 3 },
  { label: 'Settings', href: '/settings', icon: 'settings', phase: 1 },
] as const;
