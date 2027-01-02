import { Clock, FolderGit2, Inbox, Kanban, type LucideIcon, MessageSquare, Settings } from 'lucide-react';

export type Section = {
  path: '/inbox' | '/board' | '/projects' | '/assistant' | '/automations' | '/settings';
  label: string;
  icon: LucideIcon;
};

export const SECTIONS: Section[] = [
  {
    path: '/inbox',
    label: 'Inbox',
    icon: Inbox,
  },
  {
    path: '/board',
    label: 'Board',
    icon: Kanban,
  },
  {
    path: '/projects',
    label: 'Projects',
    icon: FolderGit2,
  },
  {
    path: '/assistant',
    label: 'Assistant',
    icon: MessageSquare,
  },
  {
    path: '/automations',
    label: 'Automations',
    icon: Clock,
  },
  {
    path: '/settings',
    label: 'Settings',
    icon: Settings,
  },
];
