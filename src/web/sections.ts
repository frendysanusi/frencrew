import { Clock, FolderGit2, Inbox, type LucideIcon, MessageSquare, Settings } from 'lucide-react';

export type Section = {
  path: '/inbox' | '/projects' | '/assistant' | '/automations' | '/settings';
  label: string;
  icon: LucideIcon;
  // Shown until the section has a page of its own.
  empty?: { title: string; text: string };
};

export const SECTIONS: Section[] = [
  {
    path: '/inbox',
    label: 'Inbox',
    icon: Inbox,
    empty: { title: 'Nothing here yet', text: 'What your automations find will show up here.' },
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
