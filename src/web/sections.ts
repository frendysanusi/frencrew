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
    empty: { title: 'Nothing here yet', text: 'Automation results will show up here.' },
  },
  {
    path: '/projects',
    label: 'Projects',
    icon: FolderGit2,
    empty: { title: 'No projects yet', text: 'Register a local git repo to start coding threads.' },
  },
  {
    path: '/assistant',
    label: 'Assistant',
    icon: MessageSquare,
    empty: { title: 'No conversations yet', text: 'General tasks, without a repo.' },
  },
  {
    path: '/automations',
    label: 'Automations',
    icon: Clock,
    empty: { title: 'No automations yet', text: 'Schedule a prompt to run on given days and times.' },
  },
  {
    path: '/settings',
    label: 'Settings',
    icon: Settings,
  },
];
