import { create } from 'zustand';
import type { Thread } from '../shared/types.ts';

const KEY = 'frencrew-notify';
type Permission = NotificationPermission | 'unsupported';
const permission = (): Permission =>
  typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
// A browser may refuse a site its storage. The choice then lasts until the page is closed.
const saved = () => {
  try {
    return localStorage.getItem(KEY) === 'on';
  } catch {
    return false;
  }
};

// `on`: the user wants notifications. They show only while the browser also allows them.
export const useNotify = create<{
  on: boolean;
  permission: Permission;
  setOn: (on: boolean) => Promise<void>;
}>((set) => ({
  on: saved() && permission() === 'granted',
  permission: permission(),
  async setOn(on) {
    // The browser asks the user the first time, and only after a click.
    const allowed =
      on && permission() !== 'unsupported' ? await Notification.requestPermission() : permission();
    const next = on && allowed === 'granted';
    try {
      if (next) localStorage.setItem(KEY, 'on');
      else localStorage.removeItem(KEY);
    } catch {}
    set({ on: next, permission: allowed });
  },
}));

// What to tell the user about a conversation that changed from `before`, if anything: it needs
// them, or its work ended. A run that put itself away has nothing to tell.
export function news(before: Thread | undefined, thread: Thread) {
  if (!before || before.status === thread.status || thread.archived) return null;
  if (thread.status === 'needs_you') return { title: thread.title, body: 'Needs your answer.' };
  if (before.status !== 'working') return null;
  if (thread.status === 'failed') return { title: thread.title, body: 'Failed.' };
  if (thread.status === 'done') return { title: thread.title, body: thread.report || 'Finished.' };
  return null;
}

// The name of the event that asks the page to open a conversation: a notification was clicked.
export const OPEN = 'frencrew:open';

// Shows the news, unless the user is looking at that conversation. One per conversation: a newer
// one takes the place of the last, also when several tabs are open.
export function announce(before: Thread | undefined, thread: Thread) {
  const { on } = useNotify.getState();
  const said = news(before, thread);
  if (!on || !said || permission() !== 'granted') return;
  const watching = document.visibilityState === 'visible' && document.hasFocus();
  if (watching && location.pathname.endsWith(`/${thread.id}`)) return;
  const shown = new Notification(said.title, { body: said.body, tag: thread.id });
  shown.onclick = () => {
    window.focus();
    window.dispatchEvent(new CustomEvent(OPEN, { detail: thread }));
    shown.close();
  };
}
