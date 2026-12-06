// Messages the server sends over the WebSocket.
export type ServerMessage = { type: 'hello' };

export type Cli = 'claude' | 'codex';

export type SignInStatus = {
  image: 'missing' | 'building' | 'ready' | 'failed';
  claude: boolean;
  codex: boolean;
  signingIn: Partial<Record<Cli, 'waiting' | 'done' | 'failed'>>;
};

export type SignInStart = { url: string; code?: string };
