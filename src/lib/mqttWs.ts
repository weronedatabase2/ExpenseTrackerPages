/**
 * Lightweight, zero-dependency MQTT 3.1.1 over WebSocket client.
 *
 * Designed specifically for static & hybrid web frontends (GitHub Pages + AI Studio):
 * - No external CDN script injection (works reliably in PWAs and strict CSP hosts).
 * - Automatic multi-broker failover across redundant WSS endpoints.
 * - Full MQTT 3.1.1 binary framing with partial/coalesced frame reassembly.
 * - Keepalive PINGREQ/PINGRESP watchdog + jittered exponential backoff reconnect.
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function encodeUtf8String(str: string): Uint8Array<ArrayBuffer> {
  const bytes = textEncoder.encode(str);
  const out = new Uint8Array(new ArrayBuffer(2 + bytes.length));
  out[0] = (bytes.length >> 8) & 0xff;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

function encodeRemainingLength(len: number): number[] {
  const out: number[] = [];
  let x = len;
  do {
    let encodedByte = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) encodedByte |= 0x80;
    out.push(encodedByte);
  } while (x > 0);
  return out;
}

function buildPacket(fixedHeader: number, ...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let remainingLen = 0;
  for (const p of parts) remainingLen += p.length;
  const remBytes = encodeRemainingLength(remainingLen);
  const packet = new Uint8Array(new ArrayBuffer(1 + remBytes.length + remainingLen));
  packet[0] = fixedHeader;
  for (let i = 0; i < remBytes.length; i++) {
    packet[1 + i] = remBytes[i];
  }
  let offset = 1 + remBytes.length;
  for (const p of parts) {
    packet.set(p, offset);
    offset += p.length;
  }
  return packet;
}

function concatBytes(a: Uint8Array<ArrayBuffer>, b: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  const out = new Uint8Array(new ArrayBuffer(a.length + b.length));
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

export interface MqttWsOptions {
  urls: string[];
  clientId: string;
  keepaliveSec?: number;
  connectTimeoutMs?: number;
  onConnect?: (brokerUrl: string) => void;
  onDisconnect?: () => void;
  onMessage?: (topic: string, payload: string) => void;
}

export class MqttWsClient {
  private readonly urls: string[];
  private readonly clientId: string;
  private readonly keepaliveSec: number;
  private readonly connectTimeoutMs: number;
  private readonly onConnectCb?: (brokerUrl: string) => void;
  private readonly onDisconnectCb?: () => void;
  private readonly onMessageCb?: (topic: string, payload: string) => void;

  private ws: WebSocket | null = null;
  private connected = false;
  private destroyed = false;
  private brokerIdx = 0;
  private attempt = 0;
  private nextPacketId = 1;
  private rxBuffer = new Uint8Array(0);
  private subscriptions = new Set<string>();

  private connectTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private pongTimer: number | null = null;

  constructor(opts: MqttWsOptions) {
    this.urls = opts.urls.map((u) => u.trim()).filter(Boolean);
    this.clientId = opts.clientId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 23) || 'ss_client';
    this.keepaliveSec = opts.keepaliveSec ?? 30;
    this.connectTimeoutMs = opts.connectTimeoutMs ?? 8000;
    this.onConnectCb = opts.onConnect;
    this.onDisconnectCb = opts.onDisconnect;
    this.onMessageCb = opts.onMessage;
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public start(): void {
    if (this.destroyed || this.urls.length === 0) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.openSocket();
  }

  public reconnectNow(): void {
    if (this.destroyed || this.urls.length === 0) return;
    if (this.connected) return;
    this.attempt = 0;
    this.clearReconnectTimer();
    this.closeSocket(false);
    this.openSocket();
  }

  public subscribe(topic: string): void {
    if (!topic) return;
    const isNew = !this.subscriptions.has(topic);
    this.subscriptions.add(topic);
    if (isNew && this.connected) {
      this.sendSubscribe(topic);
    }
  }

  public unsubscribe(topic: string): void {
    if (!topic || !this.subscriptions.has(topic)) return;
    this.subscriptions.delete(topic);
    if (this.connected) {
      this.sendUnsubscribe(topic);
    }
  }

  public publish(topic: string, payload: string): boolean {
    if (!topic || !this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      const topicBytes = encodeUtf8String(topic);
      const bodyBytes = textEncoder.encode(payload);
      const pkt = buildPacket(0x30, topicBytes, bodyBytes);
      this.ws.send(pkt);
      return true;
    } catch {
      return false;
    }
  }

  public destroy(): void {
    this.destroyed = true;
    this.clearReconnectTimer();
    this.closeSocket(true);
    this.subscriptions.clear();
  }

  private allocPacketId(): number {
    const id = this.nextPacketId;
    this.nextPacketId = id >= 0xffff ? 1 : id + 1;
    return id;
  }

  private openSocket(): void {
    if (this.destroyed || this.urls.length === 0) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.scheduleReconnect();
      return;
    }

    const url = this.urls[this.brokerIdx % this.urls.length];
    this.rxBuffer = new Uint8Array(0);

    let ws: WebSocket;
    try {
      ws = new WebSocket(url, ['mqtt']);
      ws.binaryType = 'arraybuffer';
    } catch {
      this.brokerIdx = (this.brokerIdx + 1) % this.urls.length;
      this.scheduleReconnect();
      return;
    }

    this.ws = ws;
    this.clearConnectTimer();
    this.connectTimer = window.setTimeout(() => {
      if (this.ws === ws && !this.connected) {
        this.handleSocketFailure(ws, true);
      }
    }, this.connectTimeoutMs);

    ws.onopen = () => {
      if (this.ws !== ws || this.destroyed) return;
      this.sendConnect(ws);
    };

    ws.onmessage = (ev) => {
      if (this.ws !== ws || this.destroyed) return;
      if (ev.data instanceof ArrayBuffer) {
        this.handleIncomingBytes(new Uint8Array(ev.data), url);
      } else if (ev.data instanceof Blob) {
        void ev.data.arrayBuffer().then((buf) => {
          if (this.ws === ws && !this.destroyed) {
            this.handleIncomingBytes(new Uint8Array(buf), url);
          }
        });
      }
    };

    ws.onerror = () => {
      if (this.ws !== ws) return;
      this.handleSocketFailure(ws, !this.connected);
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.handleSocketFailure(ws, !this.connected);
    };
  }

  private sendConnect(ws: WebSocket): void {
    const protoName = encodeUtf8String('MQTT');
    const protoLevel = new Uint8Array([0x04]); // MQTT 3.1.1
    const connectFlags = new Uint8Array([0x02]); // Clean Session
    const keepAlive = new Uint8Array([
      (this.keepaliveSec >> 8) & 0xff,
      this.keepaliveSec & 0xff,
    ]);
    const clientIdBytes = encodeUtf8String(this.clientId);
    const pkt = buildPacket(0x10, protoName, protoLevel, connectFlags, keepAlive, clientIdBytes);
    try {
      ws.send(pkt);
    } catch {
      this.handleSocketFailure(ws, true);
    }
  }

  private sendSubscribe(topic: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const pid = this.allocPacketId();
    const pidBytes = new Uint8Array([(pid >> 8) & 0xff, pid & 0xff]);
    const topicBytes = encodeUtf8String(topic);
    const qos = new Uint8Array([0x00]);
    try {
      this.ws.send(buildPacket(0x82, pidBytes, topicBytes, qos));
    } catch {
      // ignore; reconnect will resubscribe
    }
  }

  private sendUnsubscribe(topic: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const pid = this.allocPacketId();
    const pidBytes = new Uint8Array([(pid >> 8) & 0xff, pid & 0xff]);
    const topicBytes = encodeUtf8String(topic);
    try {
      this.ws.send(buildPacket(0xa2, pidBytes, topicBytes));
    } catch {
      // ignore
    }
  }

  private handleIncomingBytes(chunk: Uint8Array<ArrayBuffer>, brokerUrl: string): void {
    this.rxBuffer = concatBytes(this.rxBuffer, chunk);

    while (this.rxBuffer.length >= 2) {
      const headerByte = this.rxBuffer[0];
      let multiplier = 1;
      let remainingLength = 0;
      let lenBytes = 0;
      let completeLength = false;

      for (let i = 1; i < this.rxBuffer.length && i <= 4; i++) {
        const encoded = this.rxBuffer[i];
        remainingLength += (encoded & 0x7f) * multiplier;
        lenBytes += 1;
        if ((encoded & 0x80) === 0) {
          completeLength = true;
          break;
        }
        multiplier *= 128;
      }

      if (!completeLength) break;
      const totalLen = 1 + lenBytes + remainingLength;
      if (this.rxBuffer.length < totalLen) break;

      const body = this.rxBuffer.subarray(1 + lenBytes, totalLen);
      this.rxBuffer = this.rxBuffer.subarray(totalLen);

      this.dispatchPacket(headerByte, body, brokerUrl);
    }
  }

  private dispatchPacket(headerByte: number, body: Uint8Array, brokerUrl: string): void {
    const packetType = headerByte & 0xf0;

    if (packetType === 0x20) {
      // CONNACK
      this.clearConnectTimer();
      const returnCode = body.length >= 2 ? body[1] : 1;
      if (returnCode === 0) {
        this.connected = true;
        this.attempt = 0;
        this.startKeepalive();
        // Resubscribe all tracked topics
        this.subscriptions.forEach((topic) => this.sendSubscribe(topic));
        this.onConnectCb?.(brokerUrl);
      } else if (this.ws) {
        this.handleSocketFailure(this.ws, true);
      }
      return;
    }

    if (packetType === 0xd0) {
      // PINGRESP
      this.clearPongTimer();
      return;
    }

    if (packetType === 0x30) {
      // PUBLISH
      if (body.length < 2) return;
      const topicLen = (body[0] << 8) | body[1];
      if (body.length < 2 + topicLen) return;
      const topic = textDecoder.decode(body.subarray(2, 2 + topicLen));
      const qos = (headerByte >> 1) & 0x03;
      let payloadStart = 2 + topicLen;

      if (qos > 0) {
        if (body.length < payloadStart + 2) return;
        const pidHi = body[payloadStart];
        const pidLo = body[payloadStart + 1];
        payloadStart += 2;
        if (qos === 1 && this.ws && this.ws.readyState === WebSocket.OPEN) {
          try {
            this.ws.send(new Uint8Array([0x40, 0x02, pidHi, pidLo]));
          } catch {
            // ignore
          }
        }
      }

      const payload = textDecoder.decode(body.subarray(payloadStart));
      this.onMessageCb?.(topic, payload);
    }
  }

  private startKeepalive(): void {
    this.stopKeepalive();
    const intervalMs = Math.max(10000, this.keepaliveSec * 1000);
    this.pingTimer = window.setInterval(() => {
      if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      try {
        this.ws.send(new Uint8Array([0xc0, 0x00])); // PINGREQ
        this.clearPongTimer();
        this.pongTimer = window.setTimeout(() => {
          if (this.ws) this.handleSocketFailure(this.ws, true);
        }, 10000);
      } catch {
        if (this.ws) this.handleSocketFailure(this.ws, true);
      }
    }, intervalMs);
  }

  private stopKeepalive(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.clearPongTimer();
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private clearPongTimer(): void {
    if (this.pongTimer !== null) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private closeSocket(sendDisconnect: boolean): void {
    this.clearConnectTimer();
    this.stopKeepalive();
    const ws = this.ws;
    this.ws = null;
    const wasConnected = this.connected;
    this.connected = false;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        if (sendDisconnect && ws.readyState === WebSocket.OPEN) {
          ws.send(new Uint8Array([0xe0, 0x00])); // DISCONNECT
        }
        ws.close();
      } catch {
        // ignore
      }
    }
    if (wasConnected) {
      this.onDisconnectCb?.();
    }
  }

  private handleSocketFailure(ws: WebSocket, rotateBroker: boolean): void {
    if (this.ws !== ws) return;
    this.closeSocket(false);
    if (rotateBroker && this.urls.length > 1) {
      this.brokerIdx = (this.brokerIdx + 1) % this.urls.length;
    }
    if (!this.destroyed) {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.destroyed || this.reconnectTimer !== null) return;
    this.attempt += 1;
    // Fast initial failover between brokers (~1.5s), then exponential backoff up to 20s with jitter
    const base = Math.min(20000, 1500 * Math.pow(1.6, Math.min(this.attempt - 1, 6)));
    const jitter = Math.floor(Math.random() * 600);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, base + jitter);
  }
}
