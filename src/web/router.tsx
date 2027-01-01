import { createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import type { JSX } from 'react';
import { AutomationsPage } from './automations.tsx';
import { BoardPage } from './board.tsx';
import { HomePage } from './home.tsx';
import { InboxPage } from './inbox.tsx';
import { Layout } from './layout.tsx';
import { ProjectPage, ProjectsPage } from './projects.tsx';
import { SECTIONS, type Section } from './sections.ts';
import { SettingsPage } from './settings.tsx';
import { AssistantPage, ThreadPage } from './thread.tsx';

const PAGES: Record<Section['path'], () => JSX.Element> = {
  '/assistant': AssistantPage,
  '/automations': AutomationsPage,
  '/board': BoardPage,
  '/inbox': InboxPage,
  '/projects': ProjectsPage,
  '/settings': SettingsPage,
};

const rootRoute = createRootRoute({ component: Layout });

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: HomePage,
});

const sectionRoutes = SECTIONS.map((section) =>
  createRoute({
    getParentRoute: () => rootRoute,
    path: section.path,
    component: PAGES[section.path],
  }),
);

const threadRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/assistant/$threadId',
  component: ThreadPage,
});

const projectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectId',
  component: ProjectPage,
});

const projectThreadRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectId/$threadId',
  component: ThreadPage,
});

export const router = createRouter({
  routeTree: rootRoute.addChildren([
    indexRoute,
    ...sectionRoutes,
    threadRoute,
    projectRoute,
    projectThreadRoute,
  ]),
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
