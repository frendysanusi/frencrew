import { Clock, FolderGit2, Inbox, type LucideIcon, MessageSquare, Settings } from 'lucide-react';

export type Section = {
  path: '/inbox' | '/projects' | '/assistant' | '/automations' | '/settings';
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
