import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { decryptAesGcmJson, encryptAesGcmJson, writeFileSafe } from './cryptoHelper.js';

export type FeedbackKind = 'bug' | 'feature' | 'general';

export interface FeedbackItem {
  id: string;
  kind: FeedbackKind;
  message: string;
  workspaceId: string;
  userHandle: string;
  userName: string;
  pageContext?: string;
  status: 'new' | 'done';
  createdAt: string;
}

const FEEDBACK_SALT = 'haven-feedback-store-salt-v1';
const MAX_FEEDBACK_ITEMS = 500;

export class FeedbackStore {
  private readonly filePath: string;
  private items: FeedbackItem[] = [];

  constructor(rootDir: string) {
    fs.mkdirSync(rootDir, { recursive: true, mode: 0o700 });
    this.filePath = path.resolve(rootDir, '.haven-feedback.enc');
    this.load();
  }

  private load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = decryptAesGcmJson<FeedbackItem[]>(fs.readFileSync(this.filePath, 'utf8'), FEEDBACK_SALT);
        if (Array.isArray(parsed)) {
          this.items = parsed.filter((x) => x && typeof x.id === 'string' && typeof x.message === 'string');
          return;
        }
      }
    } catch {
      // start fresh if corrupted
    }
    this.items = [];
  }

  private persist() {
    try {
      writeFileSafe(this.filePath, encryptAesGcmJson(this.items, FEEDBACK_SALT));
    } catch (err) {
      console.error('[FeedbackStore] Failed to save feedback:', err);
    }
  }

  submit(params: {
    kind: FeedbackKind;
    message: string;
    workspaceId: string;
    userHandle: string;
    userName: string;
    pageContext?: string;
  }): FeedbackItem {
    const item: FeedbackItem = {
      id: `fb-${crypto.randomBytes(6).toString('hex')}`,
      kind: params.kind,
      message: params.message.trim().slice(0, 2000),
      workspaceId: params.workspaceId,
      userHandle: params.userHandle.trim().slice(0, 100),
      userName: params.userName.trim().slice(0, 60),
      ...(params.pageContext?.trim() ? { pageContext: params.pageContext.trim().slice(0, 80) } : {}),
      status: 'new',
      createdAt: new Date().toISOString(),
    };
    this.items.unshift(item);
    if (this.items.length > MAX_FEEDBACK_ITEMS) {
      this.items = this.items.slice(0, MAX_FEEDBACK_ITEMS);
    }
    this.persist();
    return item;
  }

  list(): FeedbackItem[] {
    return this.items.map((x) => ({ ...x }));
  }

  countUnread(): number {
    return this.items.filter((x) => x.status === 'new').length;
  }

  setStatus(id: string, status: 'new' | 'done'): FeedbackItem | null {
    const found = this.items.find((x) => x.id === id);
    if (!found) return null;
    found.status = status;
    this.persist();
    return { ...found };
  }

  remove(id: string): boolean {
    const before = this.items.length;
    this.items = this.items.filter((x) => x.id !== id);
    if (this.items.length !== before) {
      this.persist();
      return true;
    }
    return false;
  }
}
