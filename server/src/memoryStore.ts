import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuid } from 'uuid';

export type MemoryCategory = 'goal' | 'plan' | 'idea' | 'lesson' | 'preference';

export interface MemoryItem {
  id: string;
  category: MemoryCategory;
  title: string;
  detail: string;
  source: 'learned' | 'manual';
  createdAt: string;
  updatedAt: string;
}

const SALT = 'haven-local-memory-salt-v1';
const PASSPHRASE = process.env.HAVEN_VAULT_PASSPHRASE || 'haven-user-device-key-local';

function deriveKey(): Buffer {
  return crypto.scryptSync(PASSPHRASE, SALT, 32);
}

function encryptJson(data: unknown): string {
  const key = deriveKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(data), 'utf8')), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    alg: 'AES-256-GCM',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  });
}

function decryptJson<T>(raw: string): T {
  const payload = JSON.parse(raw) as { iv: string; tag: string; ciphertext: string };
  const key = deriveKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(payload.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(payload.ciphertext, 'base64')),
    decipher.final(),
  ]);
  return JSON.parse(decrypted.toString('utf8')) as T;
}

const STARTER_MEMORIES: MemoryItem[] = [
  {
    id: 'mem-1',
    category: 'preference',
    title: 'Keep answers warm, clear, and easy to read',
    detail: 'Plain everyday English with zero technical jargon.',
    source: 'learned',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'mem-2',
    category: 'lesson',
    title: 'Always ask before paying or submitting anything',
    detail: 'Check with Yes or No right inside chat before any purchase, booking, or form submission.',
    source: 'learned',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
];

export class EncryptedMemoryStore {
  private readonly memoryFile: string;
  private items: MemoryItem[] = [];
  private listeners = new Set<(items: MemoryItem[]) => void>();

  constructor(dataDir: string = process.cwd()) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.memoryFile = path.resolve(dataDir, '.haven-memory.enc');
    this.load();
  }

  private load() {
    try {
      if (fs.existsSync(this.memoryFile)) {
        const loaded = decryptJson<MemoryItem[]>(fs.readFileSync(this.memoryFile, 'utf8'));
        // Purge old internal dev-spec starter entries so everyday users only see warm consumer memories
        const cleaned = loaded.filter(
          (m) =>
            !/open-source models only|Single DM feel|Keep texts casual, direct, and helpful/i.test(
              `${m.title} ${m.detail}`
            )
        );
        this.items = cleaned.length ? cleaned : structuredClone(STARTER_MEMORIES);
        if (cleaned.length !== loaded.length) {
          this.persist();
        }
        return;
      }
    } catch {
      // fallback to starter memories
    }
    this.items = structuredClone(STARTER_MEMORIES);
    this.persist();
  }

  private persist() {
    try {
      fs.writeFileSync(this.memoryFile, encryptJson(this.items), { mode: 0o600 });
    } catch (err) {
      console.error('[Memory] Failed to persist encrypted memory:', err);
    }
  }

  onChange(fn: (items: MemoryItem[]) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    const snap = this.list();
    for (const fn of this.listeners) fn(snap);
  }

  list(): MemoryItem[] {
    return [...this.items];
  }

  reloadFromDisk(): MemoryItem[] {
    this.load();
    this.emit();
    return this.list();
  }

  add(input: {
    category: MemoryCategory;
    title: string;
    detail: string;
    source?: 'learned' | 'manual';
  }): MemoryItem {
    const normalized = input.title.trim().toLowerCase();
    const existing = this.items.find((m) => m.title.trim().toLowerCase() === normalized);
    if (existing) {
      existing.detail = input.detail.trim() || existing.detail;
      existing.updatedAt = new Date().toISOString();
      this.persist();
      this.emit();
      return existing;
    }

    const item: MemoryItem = {
      id: `mem-${uuid().slice(0, 8)}`,
      category: input.category,
      title: input.title.trim(),
      detail: input.detail.trim(),
      source: input.source || 'manual',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.items.unshift(item);
    this.persist();
    this.emit();
    return item;
  }

  delete(id: string): boolean {
    const before = this.items.length;
    this.items = this.items.filter((m) => m.id !== id);
    if (this.items.length !== before) {
      this.persist();
      this.emit();
      return true;
    }
    return false;
  }

  toPromptContext(): string {
    if (!this.items.length) return '(no saved memories yet)';
    return this.items
      .slice(0, 18)
      .map((m) => `- [${m.category}] ${m.title}: ${m.detail}`)
      .join('\n');
  }
}
