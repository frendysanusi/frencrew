import { Clock, FolderGit2, Inbox, type LucideIcon, MessageSquare, Settings } from 'lucide-react';

export type Section = {
  path: '/inbox' | '/projects' | '/assistant' | '/automations' | '/settings';
  label: string;
  icon: LucideIcon;
  emptyTitle: string;
  emptyText: string;
};

export const SECTIONS: Section[] = [
  {
    path: '/inbox',
    label: 'Inbox',
    icon: Inbox,
    emptyTitle: 'Nothing here yet',
    emptyText: 'Automation results will show up here.',
  },
  {
    path: '/projects',
    label: 'Projects',
    icon: FolderGit2,
    emptyTitle: 'No projects yet',
    emptyText: 'Register a local git repo to start coding threads.',
  },
  {
    path: '/assistant',
    label: 'Assistant',
    icon: MessageSquare,
    emptyTitle: 'No conversations yet',
    emptyText: 'General tasks, without a repo.',
  },
  {
    path: '/automations',
    label: 'Automations',
    icon: Clock,
    emptyTitle: 'No automations yet',
    emptyText: 'Schedule a prompt to run on given days and times.',
  },
  {
    path: '/settings',
    label: 'Settings',
    icon: Settings,
    emptyTitle: 'Settings',
    emptyText: 'Sign-in and models come in a later version.',
  },
];
