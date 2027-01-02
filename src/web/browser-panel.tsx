import { ArrowLeft, LoaderCircle, RotateCw, X } from 'lucide-react';
import {
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
  type WheelEvent,
} from 'react';
import { Button } from '@/components/ui/button.tsx';
import type { BrowserPage, Thread } from '../shared/types.ts';

const KEYS = new Set([
  ...['Enter', 'Tab', 'Backspace', 'Delete', 'Escape', 'Home', 'End', 'PageUp', 'PageDown'],
  ...['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'],
]);
type Held = { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean };
const modifiers = (e: Held) =>
  (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);

// The conversation's browser, live: the page the agent is on, which the user can use too.
export function BrowserPanel(props: {
  threadId: string;
  setting: Thread['browser'];
  working: boolean;
  onClose: () => void;
}) {
  const { threadId, working } = props;
  const canvas = useRef<HTMLCanvasElement>(null);
  const keyboard = useRef<HTMLTextAreaElement>(null);
  const addressBar = useRef<HTMLInputElement>(null);
  const socket = useRef<WebSocket>(undefined);
  const [state, setState] = useState<'starting' | 'open' | 'closed' | 'failed'>('starting');
  const [page, setPage] = useState<BrowserPage>({ url: '' });
  // The address as it is being typed, until it is sent or left.
  const [typed, setTyped] = useState<string | null>(null);
  // Goes up to connect again.
  const [attempt, setAttempt] = useState(0);

  const send = useCallback((action: object) => {
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify(action));
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: another attempt is another connection
  useEffect(() => {
    let left = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${scheme}://${location.host}/ws/browser/${threadId}`);
      ws.binaryType = 'blob';
      socket.current = ws;
      ws.onmessage = async ({ data }) => {
        if (typeof data === 'string') {
          setState('open');
          setPage(JSON.parse(data) as BrowserPage);
          return;
        }
        const picture = await createImageBitmap(data as Blob).catch(() => null);
        const el = canvas.current;
        if (picture && el && !left) {
          if (el.width !== picture.width) el.width = picture.width;
          if (el.height !== picture.height) el.height = picture.height;
          el.getContext('2d')?.drawImage(picture, 0, 0);
        }
        picture?.close();
        if (ws.readyState === WebSocket.OPEN) ws.send('{"do":"drawn"}');
      };
      // 4409: the sandbox is still starting.
      ws.onclose = ({ code }) => {
        if (left) return;
        if (code === 4409) retry = setTimeout(connect, 1000);
        else setState(code === 4500 ? 'failed' : 'closed');
      };
    };
    setState('starting');
    // Not at once: a page that is left again right away starts nothing.
    retry = setTimeout(connect, 0);
    return () => {
      left = true;
      clearTimeout(retry);
      socket.current?.close();
    };
  }, [threadId, attempt]);
  // A message starts the sandbox again, and the browser with it.
  useEffect(() => {
    if (working) setState((now) => (now === 'closed' ? 'starting' : now));
  }, [working]);
  useEffect(() => {
    if (state === 'starting' && socket.current?.readyState === WebSocket.CLOSED) setAttempt((n) => n + 1);
  }, [state]);

  // Where on the page, which is shown smaller or larger than it is.
  const at = (e: { clientX: number; clientY: number }) => {
    const el = canvas.current as HTMLCanvasElement;
    const box = el.getBoundingClientRect();
    return {
      x: Math.round(((e.clientX - box.left) / box.width) * el.width),
      y: Math.round(((e.clientY - box.top) / box.height) * el.height),
    };
  };
  const moved = useRef(0);
  const press = useRef({ at: 0, x: 0, y: 0, clicks: 0 });
  const mouse = (what: 'move' | 'down' | 'up') => (e: PointerEvent<HTMLCanvasElement>) => {
    const { x, y } = at(e);
    if (what === 'move') {
      if (e.timeStamp - moved.current < 30) return;
      moved.current = e.timeStamp;
      return send({ do: 'mouse', what, x, y, button: e.buttons ? 0 : -1, modifiers: modifiers(e) });
    }
    if (what === 'down') {
      e.preventDefault();
      keyboard.current?.focus({ preventScroll: true });
      e.currentTarget.setPointerCapture(e.pointerId);
      const near = Math.abs(x - press.current.x) < 5 && Math.abs(y - press.current.y) < 5;
      const again = near && e.timeStamp - press.current.at < 400;
      press.current = { at: e.timeStamp, x, y, clicks: again ? press.current.clicks + 1 : 1 };
    }
    send({
      do: 'mouse',
      what,
      x,
      y,
      button: e.button,
      clicks: press.current.clicks,
      modifiers: modifiers(e),
    });
  };
  const wheel = (e: WheelEvent) => send({ do: 'wheel', ...at(e), dx: e.deltaX, dy: e.deltaY });
  const key = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    // Every other key is the page's, Tab too, so one has to lead out.
    if (e.key === 'Escape' && e.shiftKey) addressBar.current?.focus();
    else if ((e.ctrlKey || e.metaKey) && e.key === 'a') send({ do: 'selectAll' });
    else if (KEYS.has(e.key)) send({ do: 'key', key: e.key, modifiers: modifiers(e) });
    else return;
    e.preventDefault();
  };
  // What is written or pasted. An input method's text comes when it is finished.
  const write = (el: HTMLTextAreaElement) => {
    if (el.value) send({ do: 'text', text: el.value });
    el.value = '';
  };

  // Chromium's own pages stand for an empty one.
  const blank = /^(about:|chrome:|$)/.test(page.url);
  const open = state === 'open';
  const blocked =
    props.setting === 'local' &&
    /^https?:/.test(page.url) &&
    !/^https?:\/\/(localhost|[\w-]+\.localhost|127\.[\d.]+|\[::1\])(:|\/|$)/.test(page.url);
  return (
    <aside
      aria-label="Browser"
      className="relative flex w-full min-w-0 shrink-0 flex-col border-l bg-background/80 backdrop-blur-md lg:w-1/2"
    >
      <header className="flex items-center gap-1 border-b px-3 py-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          title="Back"
          aria-label="Back"
          disabled={!open}
          className="cursor-pointer text-muted-foreground"
          onClick={() => send({ do: 'back' })}
        >
          <ArrowLeft />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          title="Reload"
          aria-label="Reload"
          disabled={!open}
          className="cursor-pointer text-muted-foreground"
          onClick={() => send({ do: 'reload' })}
        >
          <RotateCw />
        </Button>
        <form
          className="min-w-0 flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            if (typed?.trim()) send({ do: 'go', url: typed });
            setTyped(null);
            keyboard.current?.focus();
          }}
        >
          <input
            ref={addressBar}
            aria-label="Address"
            placeholder={props.setting === 'any' ? 'Enter an address' : 'localhost:3000'}
            spellCheck={false}
            disabled={!open}
            value={typed ?? (blank ? '' : page.url)}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setTyped(e.target.value)}
            onBlur={() => setTyped(null)}
            className="w-full rounded-md border border-input bg-card/80 px-2.5 py-1 text-xs"
          />
        </form>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          title="Close"
          aria-label="Close browser"
          className="cursor-pointer text-muted-foreground"
          onClick={props.onClose}
        >
          <X />
        </Button>
      </header>
      {page.dialog && open && (
        <form
          // Another question starts with its own text.
          key={page.dialog.message}
          role="alertdialog"
          aria-label="Message from the page"
          className="border-b bg-card p-3 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            send({ do: 'dialog', accept: true, text: new FormData(e.currentTarget).get('text') });
          }}
        >
          <p className="mb-2 whitespace-pre-wrap wrap-anywhere">{page.dialog.message}</p>
          {page.dialog.type === 'prompt' && (
            <input
              name="text"
              aria-label="Answer"
              defaultValue={page.dialog.text}
              className="mb-2 w-full rounded-md border border-input bg-card/80 px-2.5 py-1"
            />
          )}
          <div className="flex gap-2">
            <Button type="submit" size="sm" className="cursor-pointer">
              OK
            </Button>
            {page.dialog.type !== 'alert' && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="cursor-pointer"
                onClick={() => send({ do: 'dialog', accept: false })}
              >
                Cancel
              </Button>
            )}
          </div>
        </form>
      )}
      {page.stuck && open && (
        <div className="flex items-center justify-between gap-2 border-b bg-card px-3 py-2 text-sm">
          <p>This page isn't responding.</p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="cursor-pointer"
            onClick={() => send({ do: 'reload' })}
          >
            Reload
          </Button>
        </div>
      )}
      {blocked && open && (
        <p className="border-b bg-card px-3 py-2 text-sm">
          This conversation's browser opens local apps only.
        </p>
      )}
      <div className="flex min-h-0 flex-1 flex-col overflow-auto p-3">
        {/* There before it is shown: the first picture may be the only one. */}
        <div
          className={`relative rounded-lg border focus-within:ring-[3px] focus-within:ring-ring/30 ${open ? '' : 'hidden'}`}
        >
          <canvas
            ref={canvas}
            aria-label="Page"
            className="block w-full touch-none rounded-lg bg-white"
            onPointerDown={mouse('down')}
            onPointerMove={mouse('move')}
            onPointerUp={mouse('up')}
            onContextMenu={(e) => e.preventDefault()}
            onWheel={wheel}
          />
          {blank && (
            <p className="absolute inset-0 flex items-center justify-center rounded-lg bg-card text-sm text-muted-foreground">
              No page open yet.
            </p>
          )}
          <textarea
            ref={keyboard}
            aria-label="Type on the page. Shift+Escape leaves it."
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            className="pointer-events-none absolute top-0 left-0 size-px resize-none opacity-0"
            onKeyDown={key}
            onInput={(e) => !(e.nativeEvent as InputEvent).isComposing && write(e.currentTarget)}
            onCompositionEnd={(e) => write(e.currentTarget)}
          />
        </div>
        {!open && (
          <div className="m-auto flex flex-col items-center gap-3 text-sm text-muted-foreground">
            {state === 'starting' ? (
              <p className="flex items-center gap-2" role="status">
                <LoaderCircle size={14} className="animate-spin" aria-hidden />
                Opening the browser…
              </p>
            ) : (
              <>
                <p>{state === 'failed' ? "The browser didn't open." : 'The browser is closed.'}</p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="cursor-pointer"
                  onClick={() => setAttempt(attempt + 1)}
                >
                  {state === 'failed' ? 'Try again' : 'Open'}
                </Button>
              </>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
