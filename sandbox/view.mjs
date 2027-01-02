// Shows a conversation's browser to the user, and passes on what they do there. It runs beside
// Chromium, so what comes in is turned into a few known actions and never into other commands.
// Usage: view.mjs <port>
// Out, each as a length (4 bytes), a type (1 byte) and a body: 0 is the page's state as JSON, 1 is
// a picture as JPEG. In: one JSON action per line. A new picture is sent once the last was drawn.
import { createInterface } from 'node:readline';

const port = process.argv[2];
const say = (type, body) => {
  const head = Buffer.alloc(5);
  head.writeUInt32BE(body.length);
  head[4] = type;
  process.stdout.write(Buffer.concat([head, body]));
};

const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const ws = new WebSocket(webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});
ws.onclose = () => process.exit();

let last = 0;
const calls = new Map();
const call = (method, params = {}, sessionId = undefined) =>
  new Promise((resolve) => {
    calls.set(++last, resolve);
    ws.send(JSON.stringify({ id: last, method, params, sessionId }));
  });

// The pages there are, and the one shown: the one in front, which is where the agent works.
const pages = new Map();
let shown;
let session;
let drawn;
let dialog;
let stuck = false;
const onPage = (method, params) => session && call(method, params, session);

function tell() {
  const { url = '' } = pages.get(shown) ?? {};
  say(0, Buffer.from(JSON.stringify({ url, ...(dialog && { dialog }), ...(stuck && !dialog && { stuck }) })));
}

// Shows the page that is in front now: the first of Chromium's own list. Pages cannot be asked, as
// the agent's tools make each of them believe it is visible. Nothing tells when it changes either.
async function follow() {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const front = list.find(({ id, type }) => type === 'page' && pages.has(id));
  if (front) await show(front.id);
}
const LOOK_MS = 400;
async function keepFollowing() {
  await follow().catch(() => {});
  setTimeout(keepFollowing, LOOK_MS);
}

async function show(id) {
  if (shown === id) return;
  const before = session;
  shown = id;
  session = undefined;
  dialog = undefined;
  stuck = false;
  if (before) call('Target.detachFromTarget', { sessionId: before });
  const { result } = await call('Target.attachToTarget', { targetId: id, flatten: true });
  if (!result) return;
  // Another page took its place meanwhile.
  if (shown !== id) return void call('Target.detachFromTarget', result);
  session = result.sessionId;
  tell();
  onPage('Page.enable');
  onPage('Page.startScreencast', { format: 'jpeg', quality: 80 });
  void watch(result.sessionId);
}

// A page held up by a question from before this looked does not answer, and the question is not told
// again. Loading the page again asks it again.
const ANSWER_MS = 1500;
async function watch(from) {
  const set = (value) => {
    if (session !== from || stuck === value) return;
    stuck = value;
    tell();
  };
  const slow = setTimeout(() => set(true), ANSWER_MS);
  await call('Runtime.evaluate', { expression: '1' }, from);
  clearTimeout(slow);
  set(false);
}

const events = {
  'Target.targetCreated': ({ targetInfo }) => {
    if (targetInfo.type !== 'page') return;
    pages.set(targetInfo.targetId, targetInfo);
  },
  'Target.targetInfoChanged': ({ targetInfo }) => {
    const before = pages.get(targetInfo.targetId);
    if (!before) return;
    pages.set(targetInfo.targetId, targetInfo);
    if (shown === targetInfo.targetId && before.url !== targetInfo.url) tell();
  },
  'Target.targetDestroyed': ({ targetId }) => {
    pages.delete(targetId);
    if (shown !== targetId) return;
    session = undefined;
    if (!pages.size) void call('Target.createTarget', { url: 'about:blank' });
  },
  'Page.screencastFrame': ({ data, sessionId }, from) => {
    drawn = () => call('Page.screencastFrameAck', { sessionId }, from);
    say(1, Buffer.from(data, 'base64'));
  },
  'Page.javascriptDialogOpening': ({ message, type, defaultPrompt }) => {
    dialog = { message, type, ...(type === 'prompt' && { text: defaultPrompt }) };
    tell();
  },
  'Page.javascriptDialogClosed': () => {
    dialog = undefined;
    tell();
  },
};
ws.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (message.id) {
    calls.get(message.id)?.(message);
    calls.delete(message.id);
  } else if (!message.sessionId || message.sessionId === session) {
    events[message.method]?.(message.params, message.sessionId);
  }
};
await call('Target.setDiscoverTargets', { discover: true });
await keepFollowing();

const number = (value) => (Number.isFinite(value) ? value : 0);
const MOUSE = { move: 'mouseMoved', down: 'mousePressed', up: 'mouseReleased' };
const BUTTONS = ['left', 'middle', 'right'];
// The keys that do something rather than write a character, with the code Chromium knows each by.
const KEYS = {
  Enter: 13,
  Tab: 9,
  Backspace: 8,
  Delete: 46,
  Escape: 27,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Home: 36,
  End: 35,
  PageUp: 33,
  PageDown: 34,
};
// A bare address, as one is typed. What runs in the sandbox has no certificate.
const LOCAL = /^(localhost|.+\.localhost|127\.[\d.]+|\[::1\])(:\d+)?([/?#]|$)/i;
const address = (typed) =>
  /^https?:\/\//i.test(typed) ? typed : `${LOCAL.test(typed) ? 'http' : 'https'}://${typed}`;

const actions = {
  drawn: () => drawn?.(),
  go: ({ url }) => onPage('Page.navigate', { url: address(String(url).trim()) }),
  reload: () => onPage('Page.reload'),
  back: async () => {
    const { result } = (await onPage('Page.getNavigationHistory')) ?? {};
    const entry = result?.entries[result.currentIndex - 1];
    if (entry) onPage('Page.navigateToHistoryEntry', { entryId: entry.id });
  },
  mouse: ({ what, x, y, button, clicks, modifiers }) =>
    MOUSE[what] &&
    onPage('Input.dispatchMouseEvent', {
      type: MOUSE[what],
      x: number(x),
      y: number(y),
      button: what === 'move' && number(button) < 0 ? 'none' : (BUTTONS[button] ?? 'left'),
      // What is held down while it moves, so text can be selected and things dragged.
      buttons: what === 'move' && number(button) >= 0 ? 1 : 0,
      clickCount: what === 'move' ? 0 : number(clicks) || 1,
      modifiers: number(modifiers),
    }),
  wheel: ({ x, y, dx, dy }) =>
    onPage('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: number(x),
      y: number(y),
      deltaX: number(dx),
      deltaY: number(dy),
    }),
  text: ({ text }) => {
    const typed = String(text);
    if (typed.length > 1) return onPage('Input.insertText', { text: typed });
    onPage('Input.dispatchKeyEvent', { type: 'keyDown', key: typed, text: typed });
    onPage('Input.dispatchKeyEvent', { type: 'keyUp', key: typed });
  },
  key: ({ key, modifiers }) => {
    if (!Object.hasOwn(KEYS, key)) return;
    const event = { key, code: key, windowsVirtualKeyCode: KEYS[key], modifiers: number(modifiers) };
    onPage('Input.dispatchKeyEvent', { type: 'keyDown', ...event, ...(key === 'Enter' && { text: '\r' }) });
    onPage('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
  },
  selectAll: () =>
    onPage('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', commands: ['selectAll'] }),
  dialog: ({ accept, text }) =>
    onPage('Page.handleJavaScriptDialog', { accept: accept === true, promptText: String(text ?? '') }),
};
createInterface({ input: process.stdin })
  .on('line', (line) => {
    try {
      const action = JSON.parse(line);
      if (Object.hasOwn(actions, action.do)) void actions[action.do](action);
    } catch {}
  })
  .on('close', () => process.exit());
