import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef } from 'react';

// The thread's real terminal. It runs in the sandbox whether or not this view shows it,
// so coming back, or a dropped connection, picks it up as it is.
export default function TerminalView({ threadId }: { threadId: string }) {
  const frame = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = box.current;
    if (!el || !frame.current) return;
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      // The terminal is a night sky in both themes: the CLI draws for a dark screen.
      theme: {
        background: '#0d1220',
        foreground: '#e6ecf8',
        cursor: '#5b9dff',
        selectionBackground: '#2f3b5c',
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    fit.fit();

    const encoder = new TextEncoder();
    let socket: WebSocket | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let left = false;
    const send = (data: string | Uint8Array<ArrayBuffer>) => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(data);
    };
    const connect = () => {
      const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
      const size = `cols=${term.cols}&rows=${term.rows}`;
      socket = new WebSocket(`${scheme}://${location.host}/ws/terminal/${threadId}?${size}`);
      socket.binaryType = 'arraybuffer';
      // The terminal redraws itself for every new view. The size may have changed while connecting.
      socket.onopen = () => {
        term.reset();
        send(JSON.stringify({ cols: term.cols, rows: term.rows }));
      };
      socket.onmessage = (event) => term.write(new Uint8Array(event.data as ArrayBuffer));
      // 4404: the terminal is closed, and the page is about to show the chat again.
      socket.onclose = (event) => {
        if (!left && event.code !== 4404) retry = setTimeout(connect, 1000);
      };
    };
    connect();
    const typed = term.onData((data) => send(encoder.encode(data)));
    const sized = term.onResize(({ cols, rows }) => send(JSON.stringify({ cols, rows })));
    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(frame.current);
    term.focus();

    return () => {
      left = true;
      clearTimeout(retry);
      observer.disconnect();
      typed.dispose();
      sized.dispose();
      socket?.close();
      term.dispose();
    };
  }, [threadId]);

  // The outer box has the size the page gives it, whatever the terminal inside does.
  return (
    <div className="flex min-h-0 flex-1 p-4 pt-3">
      <div
        ref={frame}
        className="min-h-0 flex-1 overflow-hidden rounded-xl border bg-[#0d1220] p-3 shadow-lg"
      >
        <div ref={box} role="application" aria-label="Terminal" className="h-full w-full" />
      </div>
    </div>
  );
}
