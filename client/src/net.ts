import { PROTOCOL_VERSION, parseServerMessage, type ClientMessage, type ServerMessage } from '@chatscene/shared';

export type ConnState = 'connecting' | 'open' | 'closed';

export interface ConnectionHandlers {
  onMessage: (msg: ServerMessage) => void;
  onState: (state: ConnState) => void;
}

/** WebSocket с автопереподключением (экспоненциальная пауза до 15 с). */
export interface Connection {
  send(msg: ClientMessage): void;
  close(): void;
}

export function connect(url: string, h: ConnectionHandlers): Connection {
  let ws: WebSocket | null = null;
  let attempt = 0;
  let stopped = false;
  let timer: number | undefined;

  const open = (): void => {
    h.onState('connecting');
    ws = new WebSocket(url);
    ws.onopen = () => {
      attempt = 0;
      h.onState('open');
    };
    ws.onmessage = (ev: MessageEvent) => {
      if (typeof ev.data !== 'string') return;
      const msg = parseServerMessage(ev.data);
      if (!msg) return;
      if (msg.type === 'hello' && msg.protocol !== PROTOCOL_VERSION) {
        console.error('Несовместимая версия протокола', msg.protocol);
        ws?.close();
        stopped = true;
        return;
      }
      h.onMessage(msg);
    };
    ws.onclose = () => {
      h.onState('closed');
      if (stopped) return;
      const delay = Math.min(15_000, 500 * 2 ** attempt++);
      timer = window.setTimeout(open, delay);
    };
    ws.onerror = () => ws?.close();
  };
  open();

  return {
    send: (msg) => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    },
    close: () => {
      stopped = true;
      window.clearTimeout(timer);
      ws?.close();
    },
  };
}
