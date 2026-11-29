import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { PushSubscription } from 'web-push';

const require = createRequire(import.meta.url);
const webpush = require('web-push') as typeof import('web-push');

const VAPID_FILE = path.resolve(process.env.HAVEN_DATA_DIR || process.cwd(), '.haven-vapid.json');

interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

export class PushNotificationService {
  private readonly subsFile: string;
  private keys: VapidKeys;
  private subscriptions: PushSubscription[] = [];

  constructor(dataDir: string = process.cwd()) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.subsFile = path.resolve(dataDir, '.haven-push-subs.json');
    this.keys = this.loadOrCreateKeys();
    webpush.setVapidDetails(
      process.env.VAPID_SUBJECT || 'mailto:privacy@haven.local',
      this.keys.publicKey,
      this.keys.privateKey
    );
    this.loadSubscriptions();
  }

  private loadOrCreateKeys(): VapidKeys {
    try {
      if (fs.existsSync(VAPID_FILE)) {
        return JSON.parse(fs.readFileSync(VAPID_FILE, 'utf8')) as VapidKeys;
      }
    } catch {
      // regenerate
    }
    const generated = webpush.generateVAPIDKeys();
    try {
      fs.writeFileSync(VAPID_FILE, JSON.stringify(generated, null, 2), { mode: 0o600 });
    } catch (err) {
      console.error('[Push] Failed to persist VAPID keys:', err);
    }
    return generated;
  }

  private loadSubscriptions() {
    try {
      if (fs.existsSync(this.subsFile)) {
        this.subscriptions = JSON.parse(fs.readFileSync(this.subsFile, 'utf8')) as PushSubscription[];
      }
    } catch {
      this.subscriptions = [];
    }
  }

  private persistSubscriptions() {
    try {
      fs.writeFileSync(this.subsFile, JSON.stringify(this.subscriptions, null, 2), { mode: 0o600 });
    } catch (err) {
      console.error('[Push] Failed to save subscriptions:', err);
    }
  }

  getPublicKey(): string {
    return this.keys.publicKey;
  }

  getSubscriptionCount(): number {
    return this.subscriptions.length;
  }

  subscribe(sub: PushSubscription) {
    if (!sub?.endpoint) return;
    const exists = this.subscriptions.some((s) => s.endpoint === sub.endpoint);
    if (!exists) {
      this.subscriptions.push(sub);
      this.persistSubscriptions();
    }
  }

  unsubscribe(endpoint: string) {
    this.subscriptions = this.subscriptions.filter((s) => s.endpoint !== endpoint);
    this.persistSubscriptions();
  }

  async sendAll(payload: { title: string; body: string; tag?: string; url?: string }): Promise<number> {
    if (!this.subscriptions.length) return 0;
    const body = JSON.stringify({
      title: payload.title,
      body: payload.body,
      tag: payload.tag || 'haven-dm',
      url: payload.url || '/',
    });

    let delivered = 0;
    const stale: string[] = [];

    await Promise.all(
      this.subscriptions.map(async (sub) => {
        try {
          await webpush.sendNotification(sub, body);
          delivered++;
        } catch (err: unknown) {
          const status = (err as { statusCode?: number })?.statusCode;
          if (status === 404 || status === 410) {
            stale.push(sub.endpoint);
          }
        }
      })
    );

    if (stale.length) {
      this.subscriptions = this.subscriptions.filter((s) => !stale.includes(s.endpoint));
      this.persistSubscriptions();
    }
    return delivered;
  }
}
