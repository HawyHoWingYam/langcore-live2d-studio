interface RegistrationOptions {
  createSocket(): WebSocket;
  setTimeout(callback: () => void, ms: number): number;
  clearTimeout(id: number): void;
  handshakeTimeoutMs?: number;
  maxReconnectAttempts?: number;
  getHelloPayload(): unknown;
  isReady(): boolean;
  isAuthorized(): boolean;
  onAdmit(): void;
  onRevoke(status: 'error', detail: string): void;
  onReconnecting(attempt: number): void;
}

export class StageRegistrationController {
  private options: RegistrationOptions;
  private socket: WebSocket | null = null;
  private timer: number | null = null;
  private handshakeTimer: number | null = null;
  private connectAttempts = 0;

  constructor(options: RegistrationOptions) {
    this.options = options;
  }

  private clearHandshake() {
    if (this.handshakeTimer !== null) this.options.clearTimeout(this.handshakeTimer);
    this.handshakeTimer = null;
  }

  connect() {
    const opts = this.options;
    if (this.socket || this.timer !== null || !opts.isReady()) return;
    const ws = opts.createSocket();
    this.socket = ws;
    ws.onopen = () => {
      if (this.socket === ws) ws.send(JSON.stringify(opts.getHelloPayload()));
    };
    ws.onmessage = e => {
      if (this.socket !== ws) return;
      let data;
      try { data = JSON.parse(e.data); } catch { return; }
      if (data?.type !== 'welcome' && data?.type !== 'role:primary') return;
      this.clearHandshake();
      if (!data.primary) return opts.onRevoke('error', 'duplicate-primary');
      this.connectAttempts = 0;
      opts.onAdmit();
    };
    const dropped = (timeout: boolean) => {
      if (this.socket !== ws) return;
      this.clearHandshake();
      this.socket = null;
      if (timeout) ws.close();
      if (opts.isReady() && ++this.connectAttempts <= (opts.maxReconnectAttempts ?? 3)) {
        if (opts.isAuthorized()) opts.onReconnecting(this.connectAttempts);
        this.timer = opts.setTimeout(() => {
          this.timer = null;
          this.connect();
        }, 1000 * this.connectAttempts);
      } else {
        this.connectAttempts = 0;
        opts.onRevoke('error', opts.isAuthorized() ? 'registration-lost' : 'registration-failed');
      }
    };
    ws.onclose = () => dropped(false);
    this.handshakeTimer = opts.setTimeout(() => dropped(true), opts.handshakeTimeoutMs ?? 8000);
  }

  disconnect() {
    this.clearHandshake();
    if (this.timer !== null) this.options.clearTimeout(this.timer);
    this.timer = null;
    this.connectAttempts = 0;
    const previous = this.socket;
    this.socket = null;
    previous?.close();
  }

  reset() {
    this.disconnect();
  }
}
