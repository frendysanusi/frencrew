import { createRootRoute, createRoute, createRouter, redirect } from '@tanstack/react-router';
import { EmptyState, Layout } from './layout.tsx';
import { SECTIONS } from './sections.ts';

const rootRoute = createRootRoute({ component: Layout });

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  beforeLoad: () => {
    throw redirect({ to: '/inbox' });
  },
});

const sectionRoutes = SECTIONS.map((section) =>
  createRoute({
    getParentRoute: () => rootRoute,
    path: section.path,
    component: () => <EmptyState section={section} />,
  }),
);

export const router = createRouter({
  routeTree: rootRoute.addChildren([indexRoute, ...sectionRoutes]),
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
