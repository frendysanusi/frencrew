import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { router } from './router.tsx';
import './index.css';
import './theme.ts';

const root = document.getElementById('root');
if (!root) throw new Error('missing #root');

// The login link is for 127.0.0.1, and a browser keeps that cookie apart from localhost's.
if (location.hostname === 'localhost') {
  location.replace(Object.assign(new URL(location.href), { hostname: '127.0.0.1' }));
} else {
  createRoot(root).render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
}
