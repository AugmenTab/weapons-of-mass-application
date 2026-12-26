import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';

/** After a connection ends, how long its answer may take to show up in the browser. */
const LAST_WORD_MS = 2_000;

/**
 * The only way out of the browser: tunnels to one host, opened by this process. A browser repeats a
 * request by itself when a used connection breaks, without telling the page or whoever drives it.
 * Therefore the one request that sends an application gets a single connection of its own, and no
 * other exists until the answer is here.
 */
export class Exit {
  private phase: 'reading' | 'closed' | 'sending' | 'answered' = 'reading';
  private used = false;
  private readonly sockets = new Set<Socket>();
  private held: (() => void)[] = [];
  private constructor(
    private readonly server: Server,
    private readonly host: string,
    private readonly dial: Dial,
  ) {}

  static async open(host: string, dial: Dial = connect): Promise<Exit> {
    const server = createServer((_req, res) => res.writeHead(403).end());
    const exit = new Exit(server, host, dial);
    server.on('connect', (req, socket) => exit.tunnel(req.url ?? '', socket as Socket));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    return exit;
  }
  get address(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  /** Ends every connection. Nothing leaves until `once`. */
  shut(): void {
    this.phase = 'closed';
    this.held = [];
    for (const s of this.sockets) s.destroy();
  }
  /** Lets one new connection out. */
  once(): void {
    this.phase = 'sending';
  }
  /** The answer is here, so its pages may be read. */
  answered(): void {
    if (this.phase !== 'sending') return;
    this.phase = 'answered';
    for (const go of this.held.splice(0)) go();
  }
  async close(): Promise<void> {
    this.shut();
    await new Promise<void>((r) => this.server.close(() => r()));
  }

  private tunnel(to: string, browser: Socket): void {
    this.sockets.add(browser);
    browser.on('error', () => undefined);
    browser.on('close', () => this.sockets.delete(browser));
    if (to !== `${this.host}:443` || this.phase === 'closed') return void browser.destroy();
    if (this.phase === 'sending' && this.used) {
      // Refusing would fail the request that is on its way. It waits instead.
      this.held.push(() => this.join(browser));
      return;
    }
    const sending = this.phase === 'sending';
    if (sending) this.used = true;
    this.join(browser, sending);
  }
  private join(browser: Socket, sending = false): void {
    const out = this.dial(443, this.host);
    this.sockets.add(out);
    out.on('error', () => browser.destroy());
    out.on('connect', () => {
      browser.write('HTTP/1.1 200 Connection established\r\n\r\n');
      browser.pipe(out).pipe(browser);
    });
    out.on('close', () => {
      this.sockets.delete(out);
      browser.destroy();
      if (sending) setTimeout(() => this.phase === 'sending' && this.shut(), LAST_WORD_MS).unref();
    });
    browser.on('close', () => out.destroy());
  }
}
export type Dial = (port: number, host: string) => Socket;
