import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  AgentOrchestrator,
  isExplicitMemoryCommand,
  isInMorningBriefingWindow,
  sanitizePublicVerifyQuery,
  shouldReflectOnTurn,
  shouldSyncMemoryForMessage,
} from '../src/agentOrchestrator.js';
import {
  EncryptedBrainStore,
  extractWikilinks,
  getSystemProactivePrompt,
  getSystemReflectionPrompt,
  getSystemSoulPrompt,
  loadSystemBrainDocs,
  sanitizeBrainNotePath,
} from '../src/brainStore.js';
import {
  classifyProactiveGmailCandidate,
  isPhysicalLocation,
  LocalConnectorsStore,
  parseCalendarEventStart,
} from '../src/connectors.js';
import {
  cancelPendingWritesUnder,
  encryptAesGcmJson,
  flushAllPendingFileWritesAsync,
  recordFileWriteNow,
  writeFileSafe,
} from '../src/cryptoHelper.js';
import {
  EncryptedMemoryStore,
  isUnsafeSecretMemory,
  sanitizeRelevantDate,
} from '../src/memoryStore.js';
import { LocalProfileStore } from '../src/profileStore.js';
import { PushNotificationService, validatePushSubscription } from '../src/pushService.js';
import type { EngineConfig } from '../src/types.js';
import { EncryptedVault } from '../src/vault.js';
import { EphemeralVMManager } from '../src/vmManager.js';
import { WorkspaceManager } from '../src/workspaceManager.js';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haven-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length) {
    const dir = tmpDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe('EncryptedMemoryStore — zero fake starter rules & rich personal memory', () => {
  it('starts completely empty for new workspaces without preloaded system rules', () => {
    const dir = makeTmpDir();
    const store = new EncryptedMemoryStore(dir);
    assert.deepEqual(store.list(), []);
    assert.equal(store.toPromptContext(), '(no saved personal memories yet)');
  });

  it('auto-purges legacy preloaded rule memories on load and never resurrects them on empty delete', () => {
    const dir = makeTmpDir();
    const legacyBlob = encryptAesGcmJson(
      [
        {
          id: 'mem-1',
          category: 'preference',
          title: 'Keep answers warm, clear, and easy to read',
          detail: 'Plain everyday English with zero technical jargon.',
          source: 'learned',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'mem-2',
          category: 'lesson',
          title: 'Always ask before paying or submitting anything',
          detail: 'Check with Yes or No right inside chat before any purchase, booking, or form submission.',
          source: 'learned',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'mem-real',
          category: 'person',
          title: "Mom's birthday",
          detail: 'Linda turns 62 on Dec 5.',
          subject: 'Mom (Linda)',
          relevantDate: '12-05',
          source: 'learned',
          createdAt: '2026-10-01T00:00:00.000Z',
          updatedAt: '2026-10-01T00:00:00.000Z',
        },
      ],
      'haven-local-memory-salt-v1'
    );
    fs.writeFileSync(path.join(dir, '.haven-memory.enc'), legacyBlob, { mode: 0o600 });

    const store = new EncryptedMemoryStore(dir);
    assert.equal(store.list().length, 1);
    assert.equal(store.list()[0].id, 'mem-real');
    assert.equal(store.list()[0].subject, 'Mom (Linda)');
    assert.equal(store.list()[0].relevantDate, '12-05');

    // Deleting the last memory and reloading from disk must stay empty!
    assert.equal(store.delete('mem-real'), true);
    assert.deepEqual(store.reloadFromDisk(), []);
    const freshReload = new EncryptedMemoryStore(dir);
    assert.deepEqual(freshReload.list(), []);
  });

  it('supports inline updates, fuzzy dedup, secret rejection, and persistence across reload', () => {
    const dir = makeTmpDir();
    const store = new EncryptedMemoryStore(dir);
    const added = store.add({
      category: 'person',
      title: 'Dog Milo medication',
      detail: 'Takes Apoquel every morning.',
      subject: 'Milo (dog)',
      source: 'learned',
    });

    // Fuzzy dedup merges near-duplicate learned memory for the same subject/category
    const merged = store.add({
      category: 'person',
      title: 'Dog Milo medication schedule',
      detail: 'Takes Apoquel 16mg every morning with breakfast.',
      subject: 'Milo (dog)',
      source: 'learned',
    });
    assert.equal(merged.id, added.id);
    assert.equal(store.list().length, 1);

    // Inline edit persists across restart & reload
    const updated = store.update(added.id, {
      detail: 'Takes Apoquel 16mg with morning food.',
      relevantDate: '2026-12-10',
    });
    assert.ok(updated);
    assert.equal(updated.relevantDate, '2026-12-10');

    const reloaded = new EncryptedMemoryStore(dir);
    assert.equal(reloaded.list().length, 1);
    assert.equal(reloaded.list()[0].detail, 'Takes Apoquel 16mg with morning food.');
    assert.equal(reloaded.list()[0].relevantDate, '2026-12-10');
    assert.match(reloaded.toPromptContext('what does Milo take'), /\(about: Milo \(dog\)\)/);

    // Secret guard blocks sensitive patterns
    assert.equal(isUnsafeSecretMemory('Bank login', 'password is MySecret123'), true);
    assert.equal(isUnsafeSecretMemory('Card', '4111 2222 3333 4444'), true);
    assert.equal(isUnsafeSecretMemory('SSN', '123-45-6789'), true);
    assert.equal(isUnsafeSecretMemory('Redacted', '[SEALED::TOKEN_1]'), true);
    assert.equal(isUnsafeSecretMemory('Prefers aisle seats', 'Especially on Delta flights'), false);
  });

  it('finds upcoming annual & one-off important dates cleanly including Dec->Jan year rollover', () => {
    const dir = makeTmpDir();
    const store = new EncryptedMemoryStore(dir);
    store.add({
      category: 'person',
      title: "New Year's Eve anniversary",
      detail: 'Wedding anniversary',
      relevantDate: '01-01',
      source: 'manual',
    });
    store.add({
      category: 'plan',
      title: 'Tokyo flight',
      detail: 'Leaving from SFO',
      relevantDate: '2027-01-02',
      source: 'learned',
    });
    store.add({
      category: 'person',
      title: 'Distant summer birthday',
      detail: 'July 20',
      relevantDate: '07-20',
      source: 'manual',
    });

    assert.equal(sanitizeRelevantDate('MM-DD:12-05'), '12-05');
    assert.equal(sanitizeRelevantDate('2026-02-30'), undefined); // invalid calendar date

    // Dec 30, 2026 at 10:00 AM Pacific (18:00 UTC)
    const now = new Date('2026-12-30T18:00:00Z');
    const upcoming = store.findUpcomingDateMemories('America/Los_Angeles', now, 3);
    assert.equal(upcoming.length, 2);
    assert.equal(upcoming[0].item.title, "New Year's Eve anniversary");
    assert.equal(upcoming[0].daysUntil, 2);
    assert.equal(upcoming[0].targetDateIso, '2027-01-01');
    assert.equal(upcoming[1].item.title, 'Tokyo flight');
    assert.equal(upcoming[1].daysUntil, 3);
  });
});

describe('Conversational memory triggers', () => {
  it('detects curly iOS apostrophes, short personal facts, Spanish, and follow-ups while skipping noise', () => {
    assert.equal(shouldSyncMemoryForMessage('I’m vegan'), true);
    assert.equal(shouldSyncMemoryForMessage('Remember that I prefer aisle seats'), true);
    assert.equal(isExplicitMemoryCommand('Don’t forget my mom’s birthday is Dec 5'), true);
    assert.equal(shouldSyncMemoryForMessage('Mi mamá cumple años el 14 de octubre'), true);
    assert.equal(shouldSyncMemoryForMessage('Sarah, May 4', "What's your sister's name and birthday?"), true);
    assert.equal(shouldSyncMemoryForMessage('thanks!'), false);
    assert.equal(shouldSyncMemoryForMessage('What do you remember about me?'), false);
    assert.equal(shouldSyncMemoryForMessage('What is the weather in Chicago?'), false);
  });
});

describe('LocalProfileStore — proactive settings & quiet hours', () => {
  it('persists proactive settings and evaluates overnight quiet hours in user timezone', () => {
    const dir = makeTmpDir();
    const profile = new LocalProfileStore(dir);
    assert.equal(profile.get().proactiveEnabled, true);
    assert.equal(profile.get().morningBriefEnabled, true);
    assert.equal(profile.get().quietHoursStart, 22);
    assert.equal(profile.get().quietHoursEnd, 8);

    profile.update({ timeZone: 'America/Los_Angeles', quietHoursStart: 22, quietHoursEnd: 8 });
    // 11:30 PM PST on Nov 30, 2026 = Dec 1 07:30 UTC -> quiet!
    assert.equal(profile.isInQuietHours(new Date('2026-12-01T07:30:00Z')), true);
    // 2:00 PM PST on Nov 30, 2026 = Nov 30 22:00 UTC -> daytime!
    assert.equal(profile.isInQuietHours(new Date('2026-11-30T22:00:00Z')), false);

    // Turning quiet hours off (0..0) — proactive & morning check-ins stay ALWAYS ON even if legacy patch passes false!
    profile.update({ quietHoursStart: 0, quietHoursEnd: 0, proactiveEnabled: false, morningBriefEnabled: false });
    assert.equal(profile.isInQuietHours(new Date('2026-12-01T07:30:00Z')), false);

    const reloaded = new LocalProfileStore(dir);
    assert.equal(reloaded.get().proactiveEnabled, true);
    assert.equal(reloaded.get().morningBriefEnabled, true);
    assert.equal(reloaded.get().quietHoursStart, 0);
  });
});

describe('LocalConnectorsStore — Calendar, Gmail, Morning Brief & Plaid proactive triggers', () => {
  it('handles timed imminent events, all-day local dates (zero UTC shift!), and holiday filtering', () => {
    const dir = makeTmpDir();
    const store = new LocalConnectorsStore(dir);
    // Nov 30, 2026 at 5:00 PM PST = Dec 1, 2026 01:00 UTC
    const now = new Date('2026-12-01T01:00:00Z');

    store.connectRealCalendar(
      [
        {
          id: 'ev-holiday',
          title: 'Observance Day',
          start: '2026-12-01',
          startIso: '2026-12-01',
          end: '2026-12-02',
          notes: 'Public holiday in United States',
        },
        {
          id: 'ev-allday-tomorrow',
          title: 'Mom Visiting Town',
          start: '2026-12-01',
          startIso: '2026-12-01',
          end: '2026-12-02',
          location: 'San Francisco',
        },
        {
          id: 'ev-dinner-soon',
          title: 'Dinner with Sarah',
          start: '2026-12-01T01:45:00Z', // 5:45 PM PST (45 min from now)
          startIso: '2026-12-01T01:45:00Z',
          end: '2026-12-01T03:00:00Z',
          location: '560 Divisadero St, San Francisco',
          attendees: [{ name: 'Sarah', email: 'sarah@example.com' }],
        },
      ],
      'Google Calendar'
    );

    // All-day date parses as 2026-12-01 in Pacific (NOT shifted to Nov 30!)
    const allDayInfo = parseCalendarEventStart(
      { start: '2026-12-01', startIso: '2026-12-01' },
      'America/Los_Angeles'
    );
    assert.ok(allDayInfo);
    assert.equal(allDayInfo.isAllDay, true);
    assert.equal(allDayInfo.dateKey, '2026-12-01');

    // Imminent trigger catches Dinner (45 min away) and skips all-day & holiday
    const soon = store.findImminentCalendarTrigger('America/Los_Angeles', now);
    assert.ok(soon);
    assert.equal(soon.event.id, 'ev-dinner-soon');
    assert.equal(soon.physicalLocation, '560 Divisadero St, San Francisco');
    assert.equal(isPhysicalLocation('https://zoom.us/j/12345'), false);
    assert.equal(isPhysicalLocation('560 Divisadero St, San Francisco'), true);

    // Prep trigger catches tomorrow's all-day personal event (skipping holiday!)
    const prep = store.findUpcomingPrepCalendarTrigger('America/Los_Angeles', now);
    assert.ok(prep);
    assert.equal(prep.event.id, 'ev-allday-tomorrow');
  });

  it('filters Gmail promos/replied threads, prioritizes real humans & urgent emails, and clears state on disconnect', () => {
    const dir = makeTmpDir();
    const store = new LocalConnectorsStore(dir);
    const now = new Date('2026-12-01T01:00:00Z');

    store.replaceRealGoogleData(
      [],
      [
        {
          id: 'mail-promo',
          from: 'MegaStore',
          fromEmail: 'deals@megastore.com',
          subject: '50% off Flash Sale today only!',
          receivedAt: 'Nov 30, 4:00 PM',
          receivedAtIso: '2026-12-01T00:00:00Z',
          snippet: 'Shop now for huge savings. Click unsubscribe anytime.',
          actionable: true,
        },
        {
          id: 'mail-replied',
          threadId: 'thread-answered',
          from: 'Camilo',
          fromEmail: 'camilo@example.com',
          subject: 'Coffee tomorrow?',
          receivedAt: 'Nov 30, 2:00 PM',
          receivedAtIso: '2026-11-30T22:00:00Z',
          snippet: 'Want to grab coffee around 10am?',
          actionable: true,
        },
        {
          id: 'mail-doctor',
          threadId: 'thread-doc',
          from: 'Dr. Patel Office',
          fromEmail: 'scheduling@oakridgemedical.com',
          subject: 'Can we move your Thursday appointment to 2:30 PM?',
          receivedAt: 'Nov 30, 4:30 PM',
          receivedAtIso: '2026-12-01T00:30:00Z',
          snippet: 'Hi Michael, Dr. Patel had a schedule change — does 2:30 PM work?',
          actionable: true,
        },
        {
          id: 'mail-flight',
          from: 'United Airlines',
          fromEmail: 'noreply@united.com',
          subject: 'Check-in is open for your SFO to NYC flight',
          receivedAt: 'Nov 30, 4:45 PM',
          receivedAtIso: '2026-12-01T00:45:00Z',
          snippet: 'Your flight UA 412 departs tomorrow at 8:15 AM. Check in now.',
          actionable: true,
        },
      ],
      'michael@example.com',
      {
        forceEnable: true,
        sentEmails: [
          {
            id: 'sent-1',
            threadId: 'thread-answered',
            from: 'Michael',
            to: 'Camilo <camilo@example.com>',
            subject: 'Re: Coffee tomorrow?',
            receivedAt: 'Nov 30, 2:15 PM',
            receivedAtIso: '2026-11-30T22:15:00Z',
            snippet: 'Yes, 10am sounds great!',
            direction: 'sent',
          },
        ],
      }
    );

    assert.equal(
      classifyProactiveGmailCandidate(
        {
          from: 'LinkedIn',
          fromEmail: 'messages-noreply@linkedin.com',
          subject: 'People also viewed your profile',
          snippet: 'See who viewed you',
        },
        false
      ).include,
      false
    );

    const candidates = store.findProactiveGmailCandidates(now);
    const ids = candidates.map((c) => c.id);
    assert.ok(ids.includes('mail-doctor'));
    assert.ok(ids.includes('mail-flight'));
    assert.equal(ids.includes('mail-promo'), false);
    assert.equal(ids.includes('mail-replied'), false);

    // Marking evaluated persists across reload, and disconnect('gmail') wipes evaluated state cleanly
    store.markEmailsEvaluated(ids);
    const reloaded = new LocalConnectorsStore(dir);
    assert.equal(reloaded.findProactiveGmailCandidates(now).length, 0);

    reloaded.disconnect('gmail');
    reloaded.connectRealEmail(
      [
        {
          id: 'mail-doctor',
          from: 'Dr. Patel Office',
          fromEmail: 'scheduling@oakridgemedical.com',
          subject: 'Appointment update',
          receivedAt: 'Nov 30, 4:30 PM',
          receivedAtIso: '2026-12-01T00:30:00Z',
          snippet: 'Does 2:30 PM work?',
        },
      ],
      'Gmail'
    );
    assert.equal(reloaded.findProactiveGmailCandidates(now).length, 1);
  });

  it('skips empty morning briefings and catches genuine duplicate Plaid charges without coffee false positives', () => {
    const dir = makeTmpDir();
    const store = new LocalConnectorsStore(dir);
    const now = new Date('2026-11-30T17:00:00Z'); // 9:00 AM PST

    // Empty day -> null!
    assert.equal(store.buildMorningBriefingTrigger('America/Los_Angeles', [], now), null);

    // Add today's event -> non-null morning brief, and never repeats once marked nudged
    store.connectRealCalendar(
      [
        {
          id: 'ev-today',
          title: 'Product Sync',
          start: '2026-11-30T19:00:00Z', // 11:00 AM PST
          startIso: '2026-11-30T19:00:00Z',
          end: '2026-11-30T20:00:00Z',
        },
      ],
      'Google Calendar'
    );
    const brief = store.buildMorningBriefingTrigger('America/Los_Angeles', ["Mom's birthday"], now);
    assert.ok(brief);
    assert.match(brief.todayItemsSummary, /Product Sync/);
    assert.match(brief.todayItemsSummary, /Mom's birthday/);
    store.markNudged(brief.key);
    assert.equal(store.buildMorningBriefingTrigger('America/Los_Angeles', [], now), null);

    // Plaid duplicate check: ignores $6.50 Starbucks repeats, catches $59.00 gym duplicate!
    store.replaceRealPlaidData(
      [],
      [
        { id: 't1', merchant: 'Starbucks', amount: '$6.50', date: '2026-11-29', category: 'Food', account: 'Chase' },
        { id: 't2', merchant: 'Starbucks', amount: '$6.50', date: '2026-11-29', category: 'Food', account: 'Chase' },
        { id: 't3', merchant: 'Equinox Club', amount: '$59.00', date: '2026-11-29', category: 'Fitness', account: 'Chase' },
        { id: 't4', merchant: 'Equinox Club', amount: '$59.00', date: '2026-11-30', category: 'Fitness', account: 'Chase' },
      ],
      ['Chase']
    );
    const fin = store.findProactiveFinanceTrigger(now);
    assert.ok(fin);
    assert.match(fin.summary, /Equinox Club/);
  });
});

describe('AgentOrchestrator — end-to-end proactive delivery, transactional safety & memory ops', () => {
  it('never burns nudge keys when LLM fails, delivers rich Gmail & Calendar check-ins on success, and handles chat proactive toggles', async () => {
    let mockMode: 'fail_503' | 'proactive_ok' | 'gmail_triage_ok' = 'fail_503';
    const realFetch = globalThis.fetch;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = typeof init?.body === 'string' ? init.body : '';
      if (url.endsWith('/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'mock-model' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (mockMode === 'fail_503') {
        return new Response(JSON.stringify({ error: 'temporarily unavailable' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (mockMode === 'gmail_triage_ok' && body.includes('RECENT INBOX CANDIDATES')) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    shouldReachOut: true,
                    emailId: 'mail-urgent-1',
                    urgency: 'high',
                    message:
                      "Hey Michael — Dr. Patel's office emailed asking to move your checkup to 2:30 PM. Want me to draft a reply?",
                    quickReplies: ['Yes, draft a reply', 'Check my calendar'],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  text: 'Hey Michael — your dentist appointment starts in 45 minutes. Need anything before you head out?',
                  quickReplies: ['When should I leave?', 'Need to reschedule'],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const dir = makeTmpDir();
    const vault = new EncryptedVault(dir);
    const memory = new EncryptedMemoryStore(dir);
    const profile = new LocalProfileStore(dir);
    profile.update({
      userName: 'Michael',
      assistantName: 'Haven',
      onboardingCompleted: true,
      timeZone: 'America/Los_Angeles',
      quietHoursStart: 0,
      quietHoursEnd: 0, // disable quiet hours for deterministic test timing
    });
    const connectors = new LocalConnectorsStore(dir);
    const push = new PushNotificationService(dir);
    const vm = new EphemeralVMManager(vault);
    const cfg: EngineConfig = {
      provider: 'local_ollama',
      baseUrl: 'http://mock-haven-llm.local/v1',
      model: 'mock-model',
      apiKey: '',
      requireApprovalForPayments: true,
      redactPiiBeforeModel: true,
      strictDomainPinning: true,
      autoShredIdleSec: 300,
    };

    const agent = new AgentOrchestrator({
      vault,
      vm,
      memory,
      profile,
      connectors,
      push,
      dataDir: dir,
      getConfig: () => cfg,
    });

    try {
      const soonIso = new Date(Date.now() + 45 * 60_000).toISOString();
      const endIso = new Date(Date.now() + 105 * 60_000).toISOString();
      connectors.connectRealCalendar(
        [
          {
            id: 'ev-dentist-1',
            title: 'Dentist Appointment',
            start: soonIso,
            startIso: soonIso,
            end: endIso,
          },
        ],
        'Google Calendar'
      );

      // 1. When LLM returns 503, transactional safety ensures nudge key is NOT burned!
      mockMode = 'fail_503';
      const failedRes = await agent.checkProactiveNow();
      assert.equal(failedRes.triggered, false);
      assert.equal(connectors.getSnapshot().nudgedKeys.length, 0);

      // 2. When LLM recovers, proactive calendar check-in succeeds with quickReplies!
      mockMode = 'proactive_ok';
      const okRes = await agent.checkProactiveNow();
      assert.equal(okRes.triggered, true);
      assert.equal(okRes.source, 'calendar');
      const lastMsg = agent.getMessages().at(-1)!;
      assert.equal(lastMsg.isProactive, true);
      assert.equal(lastMsg.proactiveSource, 'calendar');
      assert.deepEqual(lastMsg.quickReplies, ['When should I leave?', 'Need to reschedule']);
      assert.equal(connectors.getSnapshot().nudgedKeys.length, 1);

      // 3. Gmail proactive triage delivers email heads-up and never double-fires!
      connectors.connectRealEmail(
        [
          {
            id: 'mail-urgent-1',
            from: 'Dr. Patel Office',
            fromEmail: 'scheduling@oakridgemedical.com',
            subject: 'Reschedule checkup to 2:30 PM?',
            receivedAt: 'Just now',
            receivedAtIso: new Date().toISOString(),
            snippet: 'Can we move your checkup to 2:30 PM?',
            actionable: true,
          },
        ],
        'Gmail'
      );
      mockMode = 'gmail_triage_ok';
      const gmailRes = await agent.checkProactiveNow({ manualTrigger: true });
      assert.equal(gmailRes.triggered, true);
      assert.equal(gmailRes.source, 'gmail');
      const gmailMsg = agent.getMessages().at(-1)!;
      assert.equal(gmailMsg.proactiveSource, 'gmail');
      assert.match(gmailMsg.text, /Dr\. Patel/);

      // Second check does NOT double-fire the same email!
      const secondGmailRes = await agent.checkProactiveNow({ manualTrigger: true });
      assert.equal(secondGmailRes.triggered, false);

      // 4. Multi-op conversational memory apply (add -> update -> delete + secret block)
      const appliedAdd = agent.applyMemorySyncOps([
        {
          op: 'add',
          category: 'preference',
          title: 'Prefers aisle seats',
          detail: 'Always picks aisle seats on flights.',
        },
        {
          op: 'add',
          category: 'idea',
          title: 'Unsafe secret',
          detail: 'password is leaked1234',
        },
      ]);
      assert.equal(appliedAdd.length, 1);
      assert.equal(appliedAdd[0].op, 'added');
      const savedId = appliedAdd[0].id;

      const appliedUpdate = agent.applyMemorySyncOps([
        { op: 'update', id: savedId, title: 'Prefers window seats', detail: 'Switched to window seats.' },
      ]);
      assert.equal(appliedUpdate[0].op, 'updated');
      assert.equal(memory.getById(savedId)?.title, 'Prefers window seats');

      const appliedDel = agent.applyMemorySyncOps([{ op: 'delete', id: savedId }]);
      assert.equal(appliedDel[0].op, 'deleted');
      assert.equal(memory.list().length, 0);

      // 5. Proactive intelligence stays ALWAYS ON (never silently disabled)
      assert.equal(profile.get().proactiveEnabled, true);
      assert.equal(profile.get().morningBriefEnabled, true);
    } finally {
      globalThis.fetch = realFetch;
      agent.shutdown({ discardPendingWrites: true });
      await vm.shutdown().catch(() => {});
    }
  });
});

describe('Blind-review P0 & P1 security, reliability & edge-case regressions', () => {
  it('P0-1 & P1-3: ignores benign Plaid Pending flags, refunds (+$XX), cross-account matches, and uses canonical dedupe keys', () => {
    const dir = makeTmpDir();
    const store = new LocalConnectorsStore(dir);
    const now = new Date('2026-11-30T17:00:00Z');

    // Benign "Pending" tags, refunds (+$59.00), pending+posted pairs, and cross-account pairs must NEVER fire!
    store.replaceRealPlaidData(
      [],
      [
        { id: 'tx-p1', merchant: 'Whole Foods', amount: '$84.20', date: '2026-11-29', category: 'Groceries', account: 'Chase', flag: 'Pending' },
        { id: 'tx-p2', merchant: 'Whole Foods', amount: '$84.20', date: '2026-11-30', category: 'Groceries', account: 'Chase' },
        { id: 'tx-r1', merchant: 'Target', amount: '+$59.00', date: '2026-11-29', category: 'Refund', account: 'Chase' },
        { id: 'tx-r2', merchant: 'Target', amount: '+$59.00', date: '2026-11-30', category: 'Refund', account: 'Chase' },
        { id: 'tx-x1', merchant: 'Equinox Club', amount: '$59.00', date: '2026-11-29', category: 'Fitness', account: 'Chase' },
        { id: 'tx-x2', merchant: 'Equinox Club', amount: '$59.00', date: '2026-11-30', category: 'Fitness', account: 'Amex' },
      ],
      ['Chase', 'Amex']
    );
    assert.equal(store.findProactiveFinanceTrigger(now), null);

    // Genuine non-pending flag DOES trigger
    store.replaceRealPlaidData(
      [],
      [
        { id: 'tx-fraud', merchant: 'Unknown Overseas Merchant', amount: '$412.00', date: '2026-11-30', category: 'Other', account: 'Chase', flag: 'Possible fraud' },
      ],
      ['Chase']
    );
    const flagged = store.findProactiveFinanceTrigger(now);
    assert.ok(flagged);
    assert.equal(flagged.key, 'real-plaid-flag-tx-fraud');
    assert.match(flagged.summary, /Possible fraud/);

    // Canonical sorted dedupe key regardless of transaction array order
    const dirA = makeTmpDir();
    const dirB = makeTmpDir();
    const storeA = new LocalConnectorsStore(dirA);
    const storeB = new LocalConnectorsStore(dirB);
    const txEarlier = { id: 'd1', merchant: 'Equinox Club', amount: '$59.00', date: '2026-11-28', category: 'Fitness', account: 'Chase' };
    const txLater = { id: 'd2', merchant: 'Equinox Club', amount: '$59.00', date: '2026-11-30', category: 'Fitness', account: 'Chase' };
    storeA.replaceRealPlaidData([], [txEarlier, txLater], ['Chase']);
    storeB.replaceRealPlaidData([], [txLater, txEarlier], ['Chase']);
    const dupA = storeA.findProactiveFinanceTrigger(now);
    const dupB = storeB.findProactiveFinanceTrigger(now);
    assert.ok(dupA && dupB);
    assert.equal(dupA.key, dupB.key);
  });

  it('P0-2: validatePushSubscription blocks SSRF/malformed inputs and PushNotificationService encrypts, migrates, rotates, and caps at 15', () => {
    const validKeys = {
      p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
      auth: 'tBHItJI5svbpez7KI4CCXg',
    };

    // Block SSRF targets, non-HTTPS, custom ports, unknown hosts, and malformed keys
    assert.equal(validatePushSubscription({ endpoint: 'http://169.254.169.254/latest/meta-data', keys: validKeys }).ok, false);
    assert.equal(validatePushSubscription({ endpoint: 'http://127.0.0.1:8080/api/internal/tick', keys: validKeys }).ok, false);
    assert.equal(validatePushSubscription({ endpoint: 'https://127.0.0.1/push', keys: validKeys }).ok, false);
    assert.equal(validatePushSubscription({ endpoint: 'https://evil.example.com/push/123', keys: validKeys }).ok, false);
    assert.equal(validatePushSubscription({ endpoint: 'https://fcm.googleapis.com:8443/fcm/send/abc', keys: validKeys }).ok, false);
    assert.equal(validatePushSubscription({ endpoint: 'https://user:pass@fcm.googleapis.com/fcm/send/abc', keys: validKeys }).ok, false);
    assert.equal(validatePushSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'short', auth: 'bad!' } }).ok, false);

    // Accept genuine browser push endpoints
    assert.equal(validatePushSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc123', keys: validKeys }).ok, true);
    assert.equal(validatePushSubscription({ endpoint: 'https://web.push.apple.com/QHJh_example', keys: validKeys }).ok, true);

    // Legacy plaintext migration + encryption + key rotation + 15-sub cap
    const dir = makeTmpDir();
    const prevDataDir = process.env.HAVEN_DATA_DIR;
    process.env.HAVEN_DATA_DIR = dir;
    try {
      const legacyFile = path.join(dir, '.haven-push-subs.json');
      fs.writeFileSync(
        legacyFile,
        JSON.stringify([
          { endpoint: 'https://fcm.googleapis.com/fcm/send/legacy-1', keys: validKeys },
          { endpoint: 'http://169.254.169.254/ssrf', keys: validKeys }, // should be stripped during migration!
        ])
      );
      const svc = new PushNotificationService(dir);
      assert.equal(svc.getSubscriptionCount(), 1);
      assert.equal(fs.existsSync(legacyFile), false);
      assert.equal(fs.existsSync(path.join(dir, '.haven-push-subs.enc')), true);

      // Rotating keys on the same endpoint updates without duplicating
      const rotated = svc.subscribe({
        endpoint: 'https://fcm.googleapis.com/fcm/send/legacy-1',
        keys: { ...validKeys, auth: 'rotatedAuthKey12345678' },
      });
      assert.equal(rotated.ok, true);
      assert.equal(svc.getSubscriptionCount(), 1);

      // Adding 18 distinct valid endpoints caps cleanly at 15
      for (let i = 0; i < 18; i++) {
        const res = svc.subscribe({
          endpoint: `https://fcm.googleapis.com/fcm/send/device-${i}`,
          keys: validKeys,
        });
        assert.equal(res.ok, true);
      }
      assert.equal(svc.getSubscriptionCount(), 15);

      // Reload from encrypted store preserves exact count
      const reloaded = new PushNotificationService(dir);
      assert.equal(reloaded.getSubscriptionCount(), 15);
    } finally {
      if (prevDataDir === undefined) delete process.env.HAVEN_DATA_DIR;
      else process.env.HAVEN_DATA_DIR = prevDataDir;
    }
  });

  it('P0-3: flushAllPendingFileWritesAsync flushes pending writes and markProactiveDelivered persists atomically', async () => {
    const dir = makeTmpDir();
    const testFile = path.join(dir, 'coalesce-test.json');
    const prevKService = process.env.K_SERVICE;
    process.env.K_SERVICE = 'haven-test';
    try {
      writeFileSafe(testFile, JSON.stringify({ step: 1 }));
      // Second immediate write under Cloud Run K_SERVICE is coalesced into pendingWrites
      writeFileSafe(testFile, JSON.stringify({ step: 2 }));
      await flushAllPendingFileWritesAsync();
      assert.deepEqual(JSON.parse(fs.readFileSync(testFile, 'utf8')), { step: 2 });
    } finally {
      if (prevKService === undefined) delete process.env.K_SERVICE;
      else process.env.K_SERVICE = prevKService;
    }

    const store = new LocalConnectorsStore(dir);
    store.markProactiveDelivered('real-gmail-m99', ['m99']);
    const reloaded = new LocalConnectorsStore(dir);
    assert.equal(reloaded.hasNudged('real-gmail-m99'), true);
    assert.ok(reloaded.getLastProactiveSentMs() > 0);
  });

  it('P1-1 & P1-2: clamps morning briefing start when quiet hours are Off and filters non-urgent calendar events during quiet hours', () => {
    // Quiet hours Off (0..0) must NEVER fire morning briefing at midnight..7:59 AM!
    assert.equal(isInMorningBriefingWindow(0, 1, 0, 0), false);
    assert.equal(isInMorningBriefingWindow(3, 30, 0, 0), false);
    assert.equal(isInMorningBriefingWindow(7, 59, 0, 0), false);
    assert.equal(isInMorningBriefingWindow(8, 0, 0, 0), true);
    assert.equal(isInMorningBriefingWindow(11, 30, 0, 0), true);
    assert.equal(isInMorningBriefingWindow(11, 31, 0, 0), false);

    // Custom quiet hours ending at 7 AM starts morning briefing at 7 AM; ending at 5 AM clamps to 8 AM
    assert.equal(isInMorningBriefingWindow(7, 0, 22, 7), true);
    assert.equal(isInMorningBriefingWindow(6, 59, 22, 7), false);
    assert.equal(isInMorningBriefingWindow(6, 0, 22, 5), false);
    assert.equal(isInMorningBriefingWindow(8, 0, 22, 5), true);

    // During quiet hours (urgentOnly: true), skip routine Zoom meeting but still alert for urgent flight!
    const dir = makeTmpDir();
    const store = new LocalConnectorsStore(dir);
    const now = new Date('2026-12-01T14:00:00Z'); // 6:00 AM PST (inside default 10 PM–8 AM quiet hours)
    const in45Min = new Date(now.getTime() + 45 * 60_000).toISOString();
    const in105Min = new Date(now.getTime() + 105 * 60_000).toISOString();

    store.connectRealCalendar(
      [
        {
          id: 'ev-zoom-routine',
          title: 'Daily Team Standup',
          start: in45Min,
          startIso: in45Min,
          end: in105Min,
          location: 'https://zoom.us/j/999',
        },
      ],
      'Google Calendar'
    );
    assert.equal(store.findImminentCalendarTrigger('America/Los_Angeles', now, { urgentOnly: true }), null);
    assert.ok(store.findImminentCalendarTrigger('America/Los_Angeles', now, { urgentOnly: false }));

    store.connectRealCalendar(
      [
        {
          id: 'ev-zoom-routine',
          title: 'Daily Team Standup',
          start: in45Min,
          startIso: in45Min,
          end: in105Min,
          location: 'https://zoom.us/j/999',
        },
        {
          id: 'ev-flight-urgent',
          title: 'Flight UA 412 to NYC',
          start: in45Min,
          startIso: in45Min,
          end: in105Min,
          location: 'SFO Terminal 3',
        },
      ],
      'Google Calendar'
    );
    const urgent = store.findImminentCalendarTrigger('America/Los_Angeles', now, { urgentOnly: true });
    assert.ok(urgent);
    assert.equal(urgent.event.id, 'ev-flight-urgent');
    assert.equal(urgent.isUrgentEvent, true);
  });

  it('P1-4 & P1-5: Gmail skips missing timestamps, preserves co-arriving urgent emails, retries on empty LLM completion, and coalesces concurrent manual checks', async () => {
    const dir = makeTmpDir();
    const connectors = new LocalConnectorsStore(dir);
    const nowIso = new Date().toISOString();

    // Missing receivedAtIso must be skipped (never bypass recency!)
    connectors.connectRealEmail(
      [
        {
          id: 'mail-no-date',
          from: 'Old Contact',
          fromEmail: 'old@example.com',
          subject: 'Ancient thread',
          receivedAt: 'Unknown',
          snippet: 'Can we meet?',
        },
        {
          id: 'mail-urgent-a',
          from: 'Dr. Patel',
          fromEmail: 'drpatel@clinic.org',
          subject: 'Move appointment to 3 PM?',
          receivedAt: 'Just now',
          receivedAtIso: nowIso,
          snippet: 'Does 3 PM work instead?',
          actionable: true,
        },
        {
          id: 'mail-urgent-b',
          from: 'Sarah Chen',
          fromEmail: 'sarah@example.com',
          subject: 'Dinner tonight at 7?',
          receivedAt: 'Just now',
          receivedAtIso: nowIso,
          snippet: 'Are we still on for dinner tonight?',
          actionable: true,
        },
      ],
      'Gmail'
    );

    const cands = connectors.findProactiveGmailCandidates(new Date());
    assert.deepEqual(cands.map((c) => c.id).sort(), ['mail-urgent-a', 'mail-urgent-b']);

    let mode: 'empty_completion' | 'deliver_first_then_second' | 'slow_noop_then_deliver' = 'empty_completion';
    let callCount = 0;
    const realFetch = globalThis.fetch;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = typeof init?.body === 'string' ? init.body : '';
      if (url.endsWith('/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'mock-model' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      callCount++;
      if (mode === 'empty_completion') {
        return new Response(JSON.stringify({ choices: [{ message: { content: '' } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (mode === 'slow_noop_then_deliver' && callCount === 1) {
        await new Promise((r) => setTimeout(r, 80));
        return new Response(
          JSON.stringify({ choices: [{ message: { content: JSON.stringify({ shouldReachOut: false }) } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const pickB = !body.includes('mail-urgent-a');
      const targetId = pickB ? 'mail-urgent-b' : 'mail-urgent-a';
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  shouldReachOut: true,
                  emailId: targetId,
                  urgency: 'high',
                  message: pickB ? 'Sarah asked if dinner tonight at 7 still works.' : 'Dr. Patel asked to move to 3 PM.',
                  quickReplies: ['Draft a reply'],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const vault = new EncryptedVault(dir);
    const memory = new EncryptedMemoryStore(dir);
    const profile = new LocalProfileStore(dir);
    profile.update({
      userName: 'Michael',
      onboardingCompleted: true,
      timeZone: 'America/Los_Angeles',
      quietHoursStart: 0,
      quietHoursEnd: 0,
    });
    const push = new PushNotificationService(dir);
    const vm = new EphemeralVMManager(vault);
    const cfg: EngineConfig = {
      provider: 'local_ollama',
      baseUrl: 'http://mock-haven-llm.local/v1',
      model: 'mock-model',
      apiKey: '',
      requireApprovalForPayments: true,
      redactPiiBeforeModel: true,
      strictDomainPinning: true,
      autoShredIdleSec: 300,
    };
    const agent = new AgentOrchestrator({
      vault,
      vm,
      memory,
      profile,
      connectors,
      push,
      dataDir: dir,
      getConfig: () => cfg,
    });

    try {
      // 1. Empty completion must throw/bail WITHOUT marking emails evaluated!
      mode = 'empty_completion';
      const emptyRes = await agent.checkProactiveNow({ manualTrigger: true });
      assert.equal(emptyRes.triggered, false);
      assert.equal(connectors.findProactiveGmailCandidates(new Date()).length, 2);

      // 2. Delivering email #1 only marks email #1 evaluated -> email #2 fires on next scan!
      mode = 'deliver_first_then_second';
      const firstRes = await agent.checkProactiveNow({ manualTrigger: true });
      assert.equal(firstRes.triggered, true);
      assert.match(firstRes.message || '', /Dr\. Patel/);
      assert.deepEqual(
        connectors.findProactiveGmailCandidates(new Date()).map((c) => c.id),
        ['mail-urgent-b']
      );

      const secondRes = await agent.checkProactiveNow({ manualTrigger: true });
      assert.equal(secondRes.triggered, true);
      assert.match(secondRes.message || '', /Sarah/);
      assert.equal(connectors.findProactiveGmailCandidates(new Date()).length, 0);
    } finally {
      globalThis.fetch = realFetch;
      agent.shutdown({ discardPendingWrites: true });
      await vm.shutdown().catch(() => {});
    }
  });

  it('P1-5: concurrent manualTrigger awaits an in-flight background scan and runs when background did not trigger', async () => {
    const dir = makeTmpDir();
    const connectors = new LocalConnectorsStore(dir);
    connectors.connectRealEmail(
      [
        {
          id: 'mail-bg-noop',
          from: 'Alex',
          fromEmail: 'alex@example.com',
          subject: 'Quick check-in',
          receivedAt: 'Just now',
          receivedAtIso: new Date().toISOString(),
          snippet: 'Hope you are having a good week.',
          actionable: true,
        },
      ],
      'Gmail'
    );

    let bgStarted = false;
    let resolveBgFetch!: () => void;
    const bgFetchGate = new Promise<void>((r) => {
      resolveBgFetch = r;
    });
    let llmCallNum = 0;
    const realFetch = globalThis.fetch;

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'mock-model' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      llmCallNum++;
      if (llmCallNum === 1) {
        bgStarted = true;
        await bgFetchGate;
        return new Response(
          JSON.stringify({ choices: [{ message: { content: JSON.stringify({ shouldReachOut: false }) } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  shouldReachOut: true,
                  emailId: 'mail-manual-urgent',
                  urgency: 'high',
                  message: 'Jamie asked you to call ASAP about the keys.',
                  quickReplies: ['Call Jamie'],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const vault = new EncryptedVault(dir);
    const memory = new EncryptedMemoryStore(dir);
    const profile = new LocalProfileStore(dir);
    profile.update({
      userName: 'Michael',
      onboardingCompleted: true,
      timeZone: 'America/Los_Angeles',
      quietHoursStart: 0,
      quietHoursEnd: 0,
    });
    const push = new PushNotificationService(dir);
    const vm = new EphemeralVMManager(vault);
    const cfg: EngineConfig = {
      provider: 'local_ollama',
      baseUrl: 'http://mock-haven-llm.local/v1',
      model: 'mock-model',
      apiKey: '',
      requireApprovalForPayments: true,
      redactPiiBeforeModel: true,
      strictDomainPinning: true,
      autoShredIdleSec: 300,
    };
    const agent = new AgentOrchestrator({
      vault,
      vm,
      memory,
      profile,
      connectors,
      push,
      dataDir: dir,
      getConfig: () => cfg,
    });

    try {
      // Start background scan (no cooldown yet -> enters slow LLM fetch)
      const bgPromise = agent.checkProactiveNow({ manualTrigger: false });
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(bgStarted, true);

      // While background scan is STILL in flight, user taps "Check now" AND a new urgent email arrives
      connectors.connectRealEmail(
        [
          {
            id: 'mail-manual-urgent',
            from: 'Jamie',
            fromEmail: 'jamie@example.com',
            subject: 'Can you call me ASAP?',
            receivedAt: 'Just now',
            receivedAtIso: new Date().toISOString(),
            snippet: 'Urgent question about keys.',
            actionable: true,
          },
        ],
        'Gmail'
      );
      const manualPromise = agent.checkProactiveNow({ manualTrigger: true });
      resolveBgFetch();

      const [bgRes, manualRes] = await Promise.all([bgPromise, manualPromise]);
      assert.equal(bgRes.triggered, false);
      assert.equal(manualRes.triggered, true);
      assert.equal(manualRes.source, 'gmail');
      assert.equal(llmCallNum, 2);
    } finally {
      globalThis.fetch = realFetch;
      agent.shutdown({ discardPendingWrites: true });
      await vm.shutdown().catch(() => {});
    }
  });

  it('P1-7 end-to-end: anchorMsgId attaches memoryUpdates cleanly even when chat history trims past 140 messages', async () => {
    const dir = makeTmpDir();
    // Seed 120 persisted messages with the REAL salt ('haven-chat-history-salt-v1') & timestamp field
    const seededMessages = Array.from({ length: 120 }, (_, i) => ({
      id: `seed-${i}`,
      sender: i % 2 === 0 ? 'user' : 'haven',
      kind: 'text',
      text: `Earlier message #${i}`,
      timestamp: new Date(Date.now() - (120 - i) * 60_000).toISOString(),
    }));
    fs.writeFileSync(
      path.join(dir, '.haven-messages.enc'),
      encryptAesGcmJson(seededMessages, 'haven-chat-history-salt-v1'),
      { mode: 0o600 }
    );

    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = typeof init?.body === 'string' ? init.body : '';
      if (url.endsWith('/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'mock-model' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (body.includes('EXISTING MEMORIES:')) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    operations: [
                      {
                        op: 'add',
                        category: 'preference',
                        title: 'Loves iced matcha lattes',
                        detail: 'Favorite coffee-shop order is an iced matcha latte.',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  mode: 'chat',
                  reply: "Got it — I'll remember you love iced matcha lattes!",
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const vault = new EncryptedVault(dir);
    const memory = new EncryptedMemoryStore(dir);
    const profile = new LocalProfileStore(dir);
    profile.update({ userName: 'Michael', onboardingCompleted: true });
    const connectors = new LocalConnectorsStore(dir);
    const push = new PushNotificationService(dir);
    const vm = new EphemeralVMManager(vault);
    const cfg: EngineConfig = {
      provider: 'local_ollama',
      baseUrl: 'http://mock-haven-llm.local/v1',
      model: 'mock-model',
      apiKey: '',
      requireApprovalForPayments: true,
      redactPiiBeforeModel: true,
      strictDomainPinning: true,
      autoShredIdleSec: 300,
    };
    const agent = new AgentOrchestrator({
      vault,
      vm,
      memory,
      profile,
      connectors,
      push,
      dataDir: dir,
      getConfig: () => cfg,
    });

    try {
      assert.equal(agent.getMessages().length, 120);
      // Add 10 short turns (20 messages) to reach EXACTLY 140 messages so the next turn triggers the 140->120 trim!
      for (let i = 0; i < 10; i++) {
        await agent.handleUserMessage('thanks!');
      }
      assert.equal(agent.getMessages().length, 140);

      await agent.handleUserMessage('Remember that I love iced matcha lattes');
      // Verify the 140 -> 120 history trim ACTUALLY fired during this turn!
      assert.ok(agent.getMessages().length <= 122, `Expected trimmed history <= 122, got ${agent.getMessages().length}`);
      assert.equal(memory.list().length, 1);
      assert.equal(memory.list()[0].title, 'Loves iced matcha lattes');
      const reply = agent.getMessages().at(-1)!;
      assert.equal(reply.sender, 'haven');
      assert.ok(reply.memoryUpdates && reply.memoryUpdates.length === 1);
      assert.equal(reply.memoryUpdates[0].op, 'added');
      assert.equal(reply.memoryUpdates[0].title, 'Loves iced matcha lattes');
    } finally {
      globalThis.fetch = realFetch;
      agent.shutdown({ discardPendingWrites: true });
      await vm.shutdown().catch(() => {});
    }
  });

  it('P1-6, P1-7 & P1-8: blocks split-field/subject secrets, preserves valid dates on bad patch, tightens memory trigger, and clamps Feb 29 in non-leap years', () => {
    // P1-6: Subject secrets, redacted placeholders, API keys, and split-field updates
    assert.equal(isUnsafeSecretMemory('Notes', 'ordinary text', 'sk-1234567890abcdefghijklmnop'), true);
    assert.equal(isUnsafeSecretMemory('Card info', 'Uses [REDACTED_CARD]'), true);
    assert.equal(isUnsafeSecretMemory('Tax info', 'Has [REDACTED_SSN] on file'), true);
    assert.equal(isUnsafeSecretMemory('Groq key', 'gsk_abcdefghijklmnopqrstuvwxyz123456'), true);
    assert.equal(isUnsafeSecretMemory('GitHub', 'ghp_1234567890abcdefghijklmnopqrstuvwx'), true);
    assert.equal(isUnsafeSecretMemory('Google', 'AIzaSyD1234567890abcdefghijklmnopqrs'), true);

    const dir = makeTmpDir();
    const store = new EncryptedMemoryStore(dir);
    assert.throws(() =>
      store.add({ category: 'idea', title: 'Secret', detail: 'pin: 4921', source: 'manual' })
    );
    const benign = store.add({
      category: 'idea',
      title: 'Bank password',
      detail: 'Stored in 1Password vault',
      relevantDate: '2026-12-15',
      source: 'manual',
    });
    // Split-field update combining title "Bank password" + detail ": Hunter2!" MUST be blocked!
    assert.throws(() => store.update(benign.id, { detail: ': Hunter2!' }));
    // Malformed non-empty relevantDate must NOT wipe existing valid date!
    const keptDate = store.update(benign.id, { relevantDate: 'not-a-date' });
    assert.equal(keptDate?.relevantDate, '2026-12-15');

    // P1-7: Everyday lookups do NOT fire 120B memory sync, personal disclosures DO
    assert.equal(shouldSyncMemoryForMessage('Tell me the Lakers score'), false);
    assert.equal(shouldSyncMemoryForMessage('Check my calendar for tomorrow'), false);
    assert.equal(shouldSyncMemoryForMessage('Summarize my inbox'), false);
    assert.equal(shouldSyncMemoryForMessage("I'm vegan"), true);
    assert.equal(shouldSyncMemoryForMessage("My sister Sarah's birthday is May 4"), true);

    // P1-8: Leap-day 02-29 annual memory clamps cleanly to 2026-02-28 (Sat, Feb 28) in non-leap year 2026
    store.add({
      category: 'person',
      title: 'Cousin Leo leap-day birthday',
      detail: 'Born on Feb 29',
      subject: 'Leo',
      relevantDate: '02-29',
      source: 'manual',
    });
    // Feb 26, 2026 at 10:00 AM PST (18:00 UTC) -> 2 days until Feb 28, 2026!
    const nonLeapNow = new Date('2026-02-26T18:00:00Z');
    const matches = store.findUpcomingDateMemories('America/Los_Angeles', nonLeapNow, 3);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].targetDateIso, '2026-02-28');
    assert.equal(matches[0].targetDateLabel, 'Sat, Feb 28');
    assert.equal(matches[0].daysUntil, 2);
  });

  it('Round-2 P0-1 & P1-2: revokes shared push endpoints across loaded & unloaded workspaces and encrypts VAPID keys on disk', async () => {
    const rootDir = makeTmpDir();
    const prevDataDir = process.env.HAVEN_DATA_DIR;
    process.env.HAVEN_DATA_DIR = rootDir;

    const validSub = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/shared-device-token',
      keys: {
        p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
        auth: 'tBHItJI5svbpez7KI4CCXg',
      },
    };

    const dummyCfg: EngineConfig = {
      provider: 'local_ollama',
      baseUrl: 'http://mock-haven-llm.local/v1',
      model: 'mock-model',
      apiKey: '',
      requireApprovalForPayments: true,
      redactPiiBeforeModel: true,
      strictDomainPinning: true,
      autoShredIdleSec: 300,
    };

    // P1-2: Verify legacy plaintext .haven-vapid.json migrates cleanly to encrypted .haven-vapid.enc and deletes plaintext!
    const legacyVapidFile = path.join(rootDir, '.haven-vapid.json');
    const encVapidFile = path.join(rootDir, '.haven-vapid.enc');
    const seedSvc = new PushNotificationService(path.join(rootDir, 'seed-ws'));
    const generatedPub = seedSvc.getPublicKey();
    assert.equal(fs.existsSync(encVapidFile), true);
    assert.equal(fs.existsSync(legacyVapidFile), false);
    // Ensure .haven-vapid.enc does NOT contain plaintext privateKey or publicKey strings
    const encRaw = fs.readFileSync(encVapidFile, 'utf8');
    assert.equal(encRaw.includes(generatedPub), false);
    assert.equal(encRaw.includes('"privateKey"'), false);

    // Now test cross-workspace push endpoint revocation across BOTH loaded AND unloaded workspaces!
    const wm = new WorkspaceManager({ rootDir, getConfig: () => dummyCfg, ownerPin: '123456' });
    try {
      const invite = wm.getInviteCode();
      const regA = wm.registerTester({ name: 'Alice', handle: 'alice@test.local', passcode: '111111', inviteCode: invite });
      const regB = wm.registerTester({ name: 'Bob', handle: 'bob@test.local', passcode: '222222', inviteCode: invite });
      assert.equal(regA.ok, true);
      assert.equal(regB.ok, true);
      if (!regA.ok || !regB.ok) return;

      // Subscribe Owner & Alice (both loaded runtimes)
      const ownerRt = wm.getOrCreateRuntime('owner');
      const aliceRt = wm.getOrCreateRuntime(regA.account.id);
      assert.equal(ownerRt.push.subscribe(validSub).ok, true);
      assert.equal(aliceRt.push.subscribe(validSub).ok, true);
      assert.equal(ownerRt.push.getSubscriptionCount(), 1);
      assert.equal(aliceRt.push.getSubscriptionCount(), 1);

      // Simulate restart where Alice is NOT loaded in memory (only on disk), while Bob signs in and subscribes!
      await wm.shutdownAll();
      const wm2 = new WorkspaceManager({ rootDir, getConfig: () => dummyCfg, ownerPin: '123456' });
      try {
        const ownerRt2 = wm2.getOrCreateRuntime('owner'); // loaded in memory
        assert.equal(ownerRt2.push.getSubscriptionCount(), 1);
        const bobRt2 = wm2.getOrCreateRuntime(regB.account.id);
        assert.equal(bobRt2.push.subscribe(validSub).ok, true);

        // Revoke endpoint from all workspaces other than Bob (scrubs loaded owner AND unloaded Alice on disk!)
        const removedCount = wm2.revokePushEndpointFromOtherWorkspaces(validSub.endpoint, regB.account.id);
        assert.equal(removedCount, 2);
        assert.equal(ownerRt2.push.getSubscriptionCount(), 0);
        assert.equal(bobRt2.push.getSubscriptionCount(), 1);

        // Loading Alice now MUST show 0 subscriptions!
        const aliceRt2 = wm2.getOrCreateRuntime(regA.account.id);
        assert.equal(aliceRt2.push.getSubscriptionCount(), 0);
      } finally {
        await wm2.shutdownAll();
      }
    } finally {
      await wm.shutdownAll();
      if (prevDataDir === undefined) delete process.env.HAVEN_DATA_DIR;
      else process.env.HAVEN_DATA_DIR = prevDataDir;
    }
  });

  it('Round-2 P1-1: flushAllPendingFileWritesAsync prevents stale overwrites, drains mid-wait writes, and respects cancelPendingWritesUnder', async () => {
    const dir = makeTmpDir();
    const targetFile = path.join(dir, 'race-test.json');
    const cancelFile = path.join(dir, 'restore-test.json');
    const prevKService = process.env.K_SERVICE;
    process.env.K_SERVICE = 'haven-test';
    try {
      // 1. Mid-wait newer write (V3) must NOT be overwritten by sleeping flush (V2), AND must drain before flush resolves!
      writeFileSafe(targetFile, JSON.stringify({ v: 1 }));
      writeFileSafe(targetFile, JSON.stringify({ v: 2 })); // queued
      const flushP = flushAllPendingFileWritesAsync();
      await new Promise((r) => setTimeout(r, 80));
      writeFileSafe(targetFile, JSON.stringify({ v: 3 })); // arrives while flush is sleeping for GCS window!
      await flushP;
      assert.deepEqual(JSON.parse(fs.readFileSync(targetFile, 'utf8')), { v: 3 });

      // 2. cancelPendingWritesUnder() aborts an already-sleeping flush so restored backup file is NEVER clobbered!
      writeFileSafe(cancelFile, JSON.stringify({ state: 'pre-restore-1' }));
      writeFileSafe(cancelFile, JSON.stringify({ state: 'pre-restore-2' })); // queued
      const sleepingFlush = flushAllPendingFileWritesAsync();
      await new Promise((r) => setTimeout(r, 60));
      cancelPendingWritesUnder(dir);
      fs.writeFileSync(cancelFile, JSON.stringify({ state: 'restored-backup' }), { mode: 0o600 });
      await sleepingFlush;
      assert.deepEqual(JSON.parse(fs.readFileSync(cancelFile, 'utf8')), { state: 'restored-backup' });
    } finally {
      if (prevKService === undefined) delete process.env.K_SERVICE;
      else process.env.K_SERVICE = prevKService;
    }
  });

  it('Round-2 P1-3 & P1-4 & P2-4: mid-flight ICS disconnect never resurrects calendar, concurrent manual double-tap never double-delivers, and hallucinated Gmail ID retries safely', async () => {
    const dir = makeTmpDir();
    const connectors = new LocalConnectorsStore(dir);
    connectors.connectRealCalendar([], 'iCloud', 'https://mock-ics.example.com/cal.ics');

    let icsFetchStarted = false;
    let releaseIcsFetch!: () => void;
    const icsGate = new Promise<void>((r) => {
      releaseIcsFetch = r;
    });
    let triageMode: 'hallucinate_id' | 'deliver_real' = 'hallucinate_id';
    let deliverCount = 0;

    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('mock-ics.example.com')) {
        icsFetchStarted = true;
        await icsGate;
        const icsBody = [
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'BEGIN:VEVENT',
          'UID:ics-ev-1',
          'SUMMARY:Should Not Resurrect',
          'DTSTART:20261202T180000Z',
          'DTEND:20261202T190000Z',
          'END:VEVENT',
          'END:VCALENDAR',
        ].join('\r\n');
        return new Response(icsBody, { status: 200, headers: { 'Content-Type': 'text/calendar' } });
      }
      if (url.endsWith('/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'mock-model' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (triageMode === 'hallucinate_id') {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    shouldReachOut: true,
                    emailId: 'hallucinated-nonexistent-id',
                    urgency: 'high',
                    message: 'Bogus hallucinated email alert',
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      deliverCount++;
      await new Promise((r) => setTimeout(r, 40));
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  shouldReachOut: true,
                  emailId: 'mail-real-1',
                  urgency: 'high',
                  message: 'Your landlord asked to confirm tomorrow’s maintenance visit.',
                  quickReplies: ['Reply yes'],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const vault = new EncryptedVault(dir);
    const memory = new EncryptedMemoryStore(dir);
    const profile = new LocalProfileStore(dir);
    profile.update({
      userName: 'Michael',
      onboardingCompleted: true,
      timeZone: 'America/Los_Angeles',
      quietHoursStart: 0,
      quietHoursEnd: 0,
    });
    const push = new PushNotificationService(dir);
    const vm = new EphemeralVMManager(vault);
    const cfg: EngineConfig = {
      provider: 'local_ollama',
      baseUrl: 'http://mock-haven-llm.local/v1',
      model: 'mock-model',
      apiKey: '',
      requireApprovalForPayments: true,
      redactPiiBeforeModel: true,
      strictDomainPinning: true,
      autoShredIdleSec: 300,
    };
    const agent = new AgentOrchestrator({
      vault,
      vm,
      memory,
      profile,
      connectors,
      push,
      dataDir: dir,
      getConfig: () => cfg,
    });

    try {
      // P1-3: Start forced proactive sync while ICS calendar is connected, then disconnect calendar mid-flight!
      const syncPromise = agent.checkProactiveNow({ forceSync: true, manualTrigger: true });
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(icsFetchStarted, true);
      connectors.disconnect('calendar');
      releaseIcsFetch();
      await syncPromise;

      // Disconnected calendar MUST remain disconnected with ZERO resurrected events!
      assert.equal(connectors.isConnected('calendar'), false);
      assert.equal(connectors.getEvents().length, 0);

      // P2-4: Hallucinated emailId from Gmail triage MUST throw/bail WITHOUT marking real email evaluated!
      connectors.connectRealEmail(
        [
          {
            id: 'mail-real-1',
            from: 'Landlord',
            fromEmail: 'landlord@apartments.org',
            subject: 'Maintenance visit tomorrow at 10 AM?',
            receivedAt: 'Just now',
            receivedAtIso: new Date().toISOString(),
            snippet: 'Please confirm if 10 AM works.',
            actionable: true,
          },
        ],
        'Gmail'
      );
      triageMode = 'hallucinate_id';
      const badRes = await agent.checkProactiveNow({ manualTrigger: true });
      assert.equal(badRes.triggered, false);
      assert.equal(connectors.findProactiveGmailCandidates(new Date()).length, 1);

      // P1-4: Simultaneous double-tap of manual check MUST coalesce into ONE single delivery (no duplicate messages!)
      triageMode = 'deliver_real';
      const beforeCount = agent.getMessages().length;
      const [tap1, tap2] = await Promise.all([
        agent.checkProactiveNow({ manualTrigger: true }),
        agent.checkProactiveNow({ manualTrigger: true }),
      ]);
      assert.equal(tap1.triggered, true);
      assert.equal(tap2.triggered, true);
      assert.equal(deliverCount, 1);
      assert.equal(agent.getMessages().length, beforeCount + 1);
    } finally {
      globalThis.fetch = realFetch;
      agent.shutdown({ discardPendingWrites: true });
      await vm.shutdown().catch(() => {});
    }
  });
});

describe('Active tasks, smart clarifying memory, and high-effort post-turn self-correction', () => {
  it('persists active tasks/goals with followUpAt & needsDetail, guards secrets in needsDetail, and finds proactive follow-up candidates', () => {
    const dir = makeTmpDir();
    const store = new EncryptedMemoryStore(dir);

    // Secret hidden inside needsDetail MUST be blocked!
    assert.equal(isUnsafeSecretMemory('Note', 'Regular text', '', 'password: MySecret123'), true);
    assert.throws(() =>
      store.add({
        category: 'task',
        title: 'Reset login',
        detail: 'Need to update account',
        needsDetail: 'pin: 9921',
        source: 'manual',
      })
    );

    const now = new Date('2026-12-01T18:00:00Z');
    const dueTask = store.add({
      category: 'task',
      title: 'Return Amazon running shoes',
      detail: 'Drop off at UPS store before Friday return window closes.',
      relevantDate: '2026-12-04',
      followUpAt: '2026-12-01T17:00:00Z', // 1h ago -> due now!
      source: 'learned',
    });
    const doneTask = store.add({
      category: 'task',
      title: 'Pay electric bill',
      detail: 'Paid PG&E online.',
      status: 'done',
      followUpAt: '2026-12-01T12:00:00Z',
      source: 'learned',
    });
    const vagueBirthday = store.add({
      category: 'person',
      title: "Friend's birthday (name needed)",
      detail: "A friend's birthday is December 12 — waiting for their name.",
      relevantDate: '12-12',
      needsDetail: "Which friend's birthday is Dec 12?",
      source: 'learned',
    });

    assert.equal(dueTask.status, 'active');
    assert.equal(doneTask.status, 'done');
    assert.equal(store.hasIncompleteDetailMemories(), true);
    assert.equal(store.listActiveTasksAndGoals().length, 1);

    // Reload from encrypted disk preserves status, followUpAt, and needsDetail cleanly!
    const reloaded = new EncryptedMemoryStore(dir);
    assert.equal(reloaded.getById(dueTask.id)?.status, 'active');
    assert.equal(reloaded.getById(dueTask.id)?.followUpAt, '2026-12-01T17:00:00.000Z');
    assert.equal(reloaded.getById(vagueBirthday.id)?.needsDetail, "Which friend's birthday is Dec 12?");
    assert.match(reloaded.toEditableCatalog(), /needsDetail="Which friend's birthday is Dec 12\?"/);

    // Only the active due task is returned as a proactive candidate (done task is skipped!)
    const cands = reloaded.findProactiveTaskOrGoalCandidates('America/Los_Angeles', now);
    assert.equal(cands.length, 1);
    assert.equal(cands[0].item.id, dueTask.id);
    assert.equal(cands[0].reason, 'scheduled_followup');

    // markFollowedUp records lastFollowedUpAt, clears past-due followUpAt, and suppresses immediate repeat!
    reloaded.markFollowedUp(dueTask.id, undefined, now);
    assert.equal(reloaded.findProactiveTaskOrGoalCandidates('America/Los_Angeles', now).length, 0);

    // Filling in the missing friend name clears needsDetail cleanly
    const clarified = reloaded.update(vagueBirthday.id, {
      title: "Jake's birthday",
      subject: 'Jake (friend)',
      detail: "Friend Jake's birthday is December 12.",
      needsDetail: null,
    });
    assert.equal(clarified?.title, "Jake's birthday");
    assert.equal(clarified?.subject, 'Jake (friend)');
    assert.equal(clarified?.needsDetail, undefined);
    assert.equal(reloaded.hasIncompleteDetailMemories(), false);
  });

  it('triggers conversational memory sync for 1-word clarifying replies (like "Jake") and active task phrases', () => {
    assert.equal(
      shouldSyncMemoryForMessage('Jake', 'Got Dec 12 marked down! Which friend is it so I can save their name too?'),
      true
    );
    assert.equal(shouldSyncMemoryForMessage('I need to renew my passport before our March trip'), true);
    assert.equal(shouldSyncMemoryForMessage('I finished returning those Amazon shoes!'), true);
    assert.equal(shouldSyncMemoryForMessage('All done with the dentist call'), true);
    assert.equal(shouldSyncMemoryForMessage('thanks!'), false);

    // shouldReflectOnTurn skips tiny/clarifying replies and runs on substantive answers
    assert.equal(shouldReflectOnTurn('thanks!', 'You are very welcome, let me know anytime!'), false);
    assert.equal(
      shouldReflectOnTurn(
        "Remember my friend's birthday is Dec 12",
        'Got Dec 12 noted! Which friend is it so I can save their name too?'
      ),
      false
    );
    assert.equal(
      shouldReflectOnTurn(
        'Can I bring a full-size shampoo bottle in my carry-on bag?',
        'Yes, domestic flights allow standard bottles in carry-on bags as long as they are sealed tightly.'
      ),
      true
    );
  });

  it('delivers proactive active-task check-ins and completes 2-turn smart clarifying birthday flow end-to-end', async () => {
    const dir = makeTmpDir();
    const realFetch = globalThis.fetch;
    let turnNum = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = typeof init?.body === 'string' ? init.body : '';
      if (url.endsWith('/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'mock-model' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (body.includes('ACTIVE TASKS & GOALS READY FOR CHECK-IN')) {
        const idMatch = body.match(/id=(mem-[a-z0-9]+)/);
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    shouldReachOut: true,
                    itemId: idMatch?.[1] || '',
                    message:
                      'Hey Michael — quick check-in on returning those Amazon shoes before Friday. Want me to pull up the return label?',
                    quickReplies: ['All done!', 'Pull up the label', 'Remind me tomorrow'],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (body.includes('EXISTING MEMORIES:')) {
        const existingIdMatch = body.match(/id=(mem-[a-z0-9]+) \[person[^\]]*needsDetail/);
        if (existingIdMatch && body.includes('LATEST USER MESSAGE:\\nJake')) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      operations: [
                        {
                          op: 'update',
                          id: existingIdMatch[1],
                          title: "Jake's birthday",
                          subject: 'Jake (friend)',
                          detail: "Friend Jake's birthday is December 12.",
                          relevantDate: '12-12',
                          needsDetail: null,
                        },
                      ],
                    }),
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    operations: [
                      {
                        op: 'add',
                        category: 'person',
                        title: "Friend's birthday (name needed)",
                        detail: "A friend's birthday is December 12 — waiting for their name.",
                        relevantDate: '12-12',
                        needsDetail: "Which friend's birthday is Dec 12?",
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (body.includes('second-opinion quality auditor')) {
        return new Response(
          JSON.stringify({ choices: [{ message: { content: JSON.stringify({ action: 'ok' }) } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      turnNum++;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  mode: 'chat',
                  reply:
                    turnNum === 1
                      ? 'Got Dec 12 marked down! Which friend is it so I can save their name too?'
                      : "Perfect — I've updated that to Jake's birthday on Dec 12!",
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const vault = new EncryptedVault(dir);
    const memory = new EncryptedMemoryStore(dir);
    const profile = new LocalProfileStore(dir);
    profile.update({
      userName: 'Michael',
      onboardingCompleted: true,
      timeZone: 'America/Los_Angeles',
      quietHoursStart: 0,
      quietHoursEnd: 0,
    });
    const connectors = new LocalConnectorsStore(dir);
    const push = new PushNotificationService(dir);
    const vm = new EphemeralVMManager(vault);
    const cfg: EngineConfig = {
      provider: 'local_ollama',
      baseUrl: 'http://mock-haven-llm.local/v1',
      model: 'mock-model',
      apiKey: '',
      requireApprovalForPayments: true,
      redactPiiBeforeModel: true,
      strictDomainPinning: true,
      autoShredIdleSec: 300,
    };
    const agent = new AgentOrchestrator({
      vault,
      vm,
      memory,
      profile,
      connectors,
      push,
      dataDir: dir,
      getConfig: () => cfg,
    });

    try {
      // 1. 2-turn smart birthday clarification ("Remember my friend's birthday is Dec 12" -> "Jake")
      await agent.handleUserMessage("Remember my friend's birthday is Dec 12");
      assert.equal(memory.list().length, 1);
      assert.equal(memory.list()[0].needsDetail, "Which friend's birthday is Dec 12?");
      const bdayId = memory.list()[0].id;

      await agent.handleUserMessage('Jake');
      assert.equal(memory.list().length, 1);
      assert.equal(memory.getById(bdayId)?.title, "Jake's birthday");
      assert.equal(memory.getById(bdayId)?.subject, 'Jake (friend)');
      assert.equal(memory.getById(bdayId)?.relevantDate, '12-12');
      assert.equal(memory.getById(bdayId)?.needsDetail, undefined);

      // 2. Proactive check-in on an active task due for follow-up!
      const task = memory.add({
        category: 'task',
        title: 'Return Amazon running shoes',
        detail: 'Drop off at UPS before Friday.',
        followUpAt: new Date(Date.now() - 60_000).toISOString(),
        source: 'learned',
      });
      const res1 = await agent.checkProactiveNow();
      assert.equal(res1.triggered, true);
      assert.equal(res1.source, 'task');
      assert.match(res1.message || '', /Amazon shoes/);
      assert.ok(memory.getById(task.id)?.lastFollowedUpAt);

      // Second immediate scan does NOT re-nag the same task!
      const res2 = await agent.checkProactiveNow();
      assert.equal(res2.triggered, false);
    } finally {
      globalThis.fetch = realFetch;
      agent.shutdown({ discardPendingWrites: true });
      await vm.shutdown().catch(() => {});
    }
  });

  it('runs high-effort post-turn self-correction: silent when right, corrects contradictions, verifies via live web search, and cancels on new user turn', async () => {
    let scenario: 'ok' | 'direct_correct' | 'web_verify_catches_error' | 'web_verify_confirms_ok' | 'stale_cancelled' =
      'ok';
    let releaseSlowAudit!: () => void;
    let slowAuditStarted = false;
    const realFetch = globalThis.fetch;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = typeof init?.body === 'string' ? init.body : '';
      if (url.endsWith('/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'mock-model' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      // Live Groq browser_search verification call
      if (body.includes('"browser_search"')) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content:
                    'TSA liquid rule limits carry-on liquids to 3.4 oz (100 ml) containers inside a single quart-sized bag. Full-size shampoo bottles must be placed in checked baggage.',
                  executed_tools: [{ type: 'browser_search' }],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      // Second-pass comparison against live web facts
      if (body.includes('LIVE VERIFIED FACTS:')) {
        const shouldFollowUp = scenario === 'web_verify_catches_error';
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify(
                    shouldFollowUp
                      ? {
                          shouldFollowUp: true,
                          message:
                            'Quick follow-up — I double-checked TSA rules and caught my mistake: carry-on liquids are still capped at 3.4 oz (100 ml), so a full-size shampoo bottle needs to go in a checked bag.',
                          quickReplies: ['Thanks for catching that!', 'Check other TSA rules'],
                        }
                      : { shouldFollowUp: false }
                  ),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      // First-pass post-turn reflection auditor
      if (body.includes('second-opinion quality auditor')) {
        if (scenario === 'stale_cancelled') {
          slowAuditStarted = true;
          await new Promise<void>((r) => {
            releaseSlowAudit = r;
          });
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      action: 'correct',
                      message: 'Stale correction that MUST be aborted because user already moved on.',
                    }),
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (scenario === 'direct_correct') {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      action: 'correct',
                      reason: 'Missed user calendar conflict on Thursday at 6 PM',
                      message:
                        'Quick correction — I just double-checked your calendar and noticed you have Dentist at 6 PM Thursday, so 7:30 PM would work better for dinner.',
                      quickReplies: ['Move dinner to 7:30 PM', 'Keep it as is'],
                    }),
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (scenario === 'web_verify_catches_error' || scenario === 'web_verify_confirms_ok') {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      action: 'verify_web',
                      verifyQuery: 'TSA carry-on shampoo bottle size limit 3.4 oz rule',
                      claimToCheck: 'Carry-on bags allow full-size shampoo bottles',
                    }),
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ choices: [{ message: { content: JSON.stringify({ action: 'ok' }) } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      // Normal router chat reply
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  mode: 'chat',
                  reply:
                    'Sure thing — Thursday evening at 6 PM looks wide open, and full-size shampoo bottles are totally fine in a carry-on bag!',
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const dir = makeTmpDir();
    const vault = new EncryptedVault(dir);
    const memory = new EncryptedMemoryStore(dir);
    const profile = new LocalProfileStore(dir);
    profile.update({ userName: 'Michael', onboardingCompleted: true, timeZone: 'America/Los_Angeles' });
    const connectors = new LocalConnectorsStore(dir);
    const push = new PushNotificationService(dir);
    const vm = new EphemeralVMManager(vault);
    // Use private_vpc Groq URL so runGroqBrowserSearch executes cleanly against our fetch mock
    const cfg: EngineConfig = {
      provider: 'private_vpc',
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'openai/gpt-oss-120b',
      apiKey: 'mock-key',
      requireApprovalForPayments: true,
      redactPiiBeforeModel: true,
      strictDomainPinning: true,
      autoShredIdleSec: 300,
    };
    const agent = new AgentOrchestrator({
      vault,
      vm,
      memory,
      profile,
      connectors,
      push,
      dataDir: dir,
      getConfig: () => cfg,
    });

    try {
      // Case A: Solid reply -> stays silent (zero extra follow-up messages!)
      scenario = 'ok';
      const countA = agent.getMessages().length;
      await agent.handleUserMessage('What is a good easy pasta recipe for dinner?');
      await agent.waitForPendingReflection();
      assert.equal(agent.getMessages().length, countA + 2); // user + 1 reply only!

      // Case B: Direct self-correction catching calendar/memory contradiction -> sends proactive correction without setting cooldown!
      scenario = 'direct_correct';
      const countB = agent.getMessages().length;
      await agent.handleUserMessage('Is Thursday evening free for dinner?');
      await agent.waitForPendingReflection();
      assert.equal(agent.getMessages().length, countB + 3);
      const corrB = agent.getMessages().at(-1)!;
      assert.equal(corrB.isProactive, true);
      assert.equal(corrB.proactiveSource, 'correction');
      assert.match(corrB.text, /Dentist at 6 PM/);
      assert.equal(connectors.getLastProactiveSentMs(), 0); // did NOT put Calendar/Gmail in 25-min cooldown!

      // Case C: Live web verification catches factual mistake -> sends verified follow-up correction!
      scenario = 'web_verify_catches_error';
      const countC = agent.getMessages().length;
      await agent.handleUserMessage('Can I pack a full-size shampoo bottle in my carry-on bag?');
      await agent.waitForPendingReflection();
      assert.equal(agent.getMessages().length, countC + 3);
      const corrC = agent.getMessages().at(-1)!;
      assert.equal(corrC.proactiveSource, 'correction');
      assert.match(corrC.text, /3\.4 oz/);

      // Case D: Live web verification confirms original reply was right -> stays silent!
      scenario = 'web_verify_confirms_ok';
      const countD = agent.getMessages().length;
      await agent.handleUserMessage('What is the standard carry-on liquid rule for TSA?');
      await agent.waitForPendingReflection();
      assert.equal(agent.getMessages().length, countD + 2);

      // Case E: User starts a new message while reflection is in flight -> stale correction aborts cleanly!
      scenario = 'stale_cancelled';
      await agent.handleUserMessage('Tell me about Thursday evening availability please');
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(slowAuditStarted, true);
      scenario = 'ok';
      const nextTurnPromise = agent.handleUserMessage('Actually never mind, tell me a quick joke instead');
      releaseSlowAudit();
      await nextTurnPromise;
      await agent.waitForPendingReflection();
      assert.equal(
        agent.getMessages().some((m) => m.text.includes('MUST be aborted')),
        false
      );
    } finally {
      globalThis.fetch = realFetch;
      agent.shutdown({ discardPendingWrites: true });
      await vm.shutdown().catch(() => {});
    }
  });

  it('Round-3 P0 & P1 regressions: verifyQuery PII scrubbing, future followUpAt respect, task/date separation, category-change status cleanup, restore turnSeq cancel, and Yes/snooze memory sync', async () => {
    // P0-1: sanitizePublicVerifyQuery strictly blocks emails, URLs, redaction placeholders, and secrets
    assert.equal(sanitizePublicVerifyQuery('TSA carry-on liquid limit 3.4 oz'), 'TSA carry-on liquid limit 3.4 oz');
    assert.equal(sanitizePublicVerifyQuery('Check michael@gmail.com account status'), null);
    assert.equal(sanitizePublicVerifyQuery('Is https://usps-track-fee.xyz safe?'), null);
    assert.equal(sanitizePublicVerifyQuery('Verify [REDACTED_NAME] flight policy'), null);
    assert.equal(sanitizePublicVerifyQuery('Check [SEALED::TOKEN_1] hours'), null);
    assert.equal(sanitizePublicVerifyQuery('password: SuperSecret123'), null);

    // P1-5: Yes/Yep task completion replies & snooze quick replies trigger memory sync when tasks are active
    assert.equal(
      shouldSyncMemoryForMessage('Yes!', 'Did you finish returning those Amazon shoes?', true),
      true
    );
    assert.equal(
      shouldSyncMemoryForMessage('Check back tomorrow', 'Hey Michael — quick check-in on returning those shoes.', true),
      true
    );
    assert.equal(
      shouldSyncMemoryForMessage('Remind me Friday', 'Quick check-in on passport renewal.', true),
      true
    );
    assert.equal(shouldReflectOnTurn('Thanks for catching that!', 'Anytime — happy I caught it for you!'), false);

    // P0-2, P1-1, P1-2, P2-2: MemoryStore future followUpAt, task/date separation, category switch cleanup, morning relevance
    const dir = makeTmpDir();
    const store = new EncryptedMemoryStore(dir);
    const now = new Date('2026-12-01T18:00:00Z'); // Dec 1 10 AM PST

    // Future followUpAt (Dec 5) MUST NOT fall through to generic 24h check-in even if created 3 days ago!
    const scheduledFuture = store.add({
      category: 'task',
      title: 'Follow up with contractor',
      detail: 'Wait until Friday before checking in.',
      followUpAt: '2026-12-05T17:00:00Z',
      source: 'learned',
    });
    // Backdate createdAt/updatedAt on disk by 3 days to prove future followUpAt still suppresses early nagging!
    const rawItems = store.list();
    rawItems[0].createdAt = '2026-11-28T10:00:00.000Z';
    rawItems[0].updatedAt = '2026-11-28T10:00:00.000Z';
    fs.writeFileSync(
      path.join(dir, '.haven-memory.enc'),
      encryptAesGcmJson(rawItems, 'haven-local-memory-salt-v1'),
      { mode: 0o600 }
    );
    store.reloadFromDisk();
    assert.equal(store.findProactiveTaskOrGoalCandidates('America/Los_Angeles', now).length, 0);

    // Distant task (60 days away) is excluded from findMorningRelevantTasks; due-soon task is included!
    const distantTask = store.add({
      category: 'task',
      title: 'Renew passport before March trip',
      detail: 'Submit renewal form.',
      relevantDate: '2027-02-15',
      source: 'learned',
    });
    const dueSoonTask = store.add({
      category: 'task',
      title: 'Return Amazon shoes',
      detail: 'Drop off at UPS by Dec 3.',
      relevantDate: '2026-12-03',
      source: 'learned',
    });
    const completedTask = store.add({
      category: 'task',
      title: 'Pay electric bill',
      detail: 'Paid.',
      relevantDate: '2026-12-02',
      status: 'done',
      source: 'learned',
    });
    const realBirthday = store.add({
      category: 'person',
      title: "Sarah's birthday",
      detail: 'Dec 2',
      subject: 'Sarah',
      relevantDate: '12-02',
      source: 'learned',
    });

    // P1-1: findUpcomingDateMemories returns ONLY realBirthday (excludes active & done tasks -> zero double-firing!)
    const upcomingDates = store.findUpcomingDateMemories('America/Los_Angeles', now, 3);
    assert.deepEqual(
      upcomingDates.map((u) => u.item.id),
      [realBirthday.id]
    );

    // P2-2: findMorningRelevantTasks includes dueSoonTask, skips distantTask and completedTask!
    const morningTasks = store.findMorningRelevantTasks('America/Los_Angeles', now);
    assert.deepEqual(
      morningTasks.map((m) => m.id),
      [dueSoonTask.id]
    );

    // P1-2: Switching a completed task to category 'idea' strips status & followUpAt cleanly!
    const converted = store.update(completedTask.id, { category: 'idea' });
    assert.equal(converted?.category, 'idea');
    assert.equal(converted?.status, undefined);
    assert.equal(converted?.followUpAt, undefined);
    assert.ok(scheduledFuture.id && distantTask.id);

    // P0-1 & P1-4: Anti-phishing scam check skips reflection completely, and reloadMessagesFromDisk() cancels in-flight reflection!
    let reflectionCalls = 0;
    let releaseRestoreAudit!: () => void;
    let restoreAuditStarted = false;
    const realFetch = globalThis.fetch;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = typeof init?.body === 'string' ? init.body : '';
      if (url.endsWith('/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'mock-model' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (body.includes('second-opinion quality auditor')) {
        reflectionCalls++;
        restoreAuditStarted = true;
        await new Promise<void>((r) => {
          releaseRestoreAudit = r;
        });
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    action: 'correct',
                    message: 'Pre-restore stale correction MUST NOT appear!',
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  mode: 'chat',
                  reply: 'That sounds like a standard household rule — let me know if you want to check more details.',
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const dir2 = makeTmpDir();
    const vault2 = new EncryptedVault(dir2);
    const memory2 = new EncryptedMemoryStore(dir2);
    const profile2 = new LocalProfileStore(dir2);
    profile2.update({ userName: 'Michael', onboardingCompleted: true });
    const connectors2 = new LocalConnectorsStore(dir2);
    const push2 = new PushNotificationService(dir2);
    const vm2 = new EphemeralVMManager(vault2);
    const cfg2: EngineConfig = {
      provider: 'local_ollama',
      baseUrl: 'http://mock-haven-llm.local/v1',
      model: 'mock-model',
      apiKey: '',
      requireApprovalForPayments: true,
      redactPiiBeforeModel: true,
      strictDomainPinning: true,
      autoShredIdleSec: 300,
    };
    const agent2 = new AgentOrchestrator({
      vault: vault2,
      vm: vm2,
      memory: memory2,
      profile: profile2,
      connectors: connectors2,
      push: push2,
      dataDir: dir2,
      getConfig: () => cfg2,
    });

    try {
      // Scam link turn MUST NOT invoke reflection auditor!
      await agent2.handleUserMessage('Is this USPS link real? http://usps-parcel-fee.xyz/pay');
      await agent2.waitForPendingReflection();
      assert.equal(reflectionCalls, 0);

      // Backup restore (`reloadMessagesFromDisk()`) mid-flight MUST cancel in-flight reflection!
      await agent2.handleUserMessage('Tell me how much carry-on luggage weight is allowed internationally');
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(restoreAuditStarted, true);
      agent2.reloadMessagesFromDisk();
      releaseRestoreAudit();
      await agent2.waitForPendingReflection();
      assert.equal(
        agent2.getMessages().some((m) => m.text.includes('Pre-restore stale correction')),
        false
      );
    } finally {
      globalThis.fetch = realFetch;
      agent2.shutdown({ discardPendingWrites: true });
      await vm2.shutdown().catch(() => {});
    }
  });
});

describe('Linked-Markdown Brain (SOUL.md, PROACTIVE.md, REFLECTION.md, MEMORY.md & Associative Graph)', () => {
  it('loads real interlinked system brain docs (SOUL, PROACTIVE, REFLECTION) and enforces strict read-only & path security', () => {
    const docs = loadSystemBrainDocs();
    assert.ok(docs['SOUL.md']?.content.includes('[[PROACTIVE.md]]'));
    assert.ok(docs['SOUL.md']?.content.includes('[[REFLECTION.md]]'));
    assert.ok(docs['SOUL.md']?.content.includes('[[MEMORY.md]]'));
    assert.ok(getSystemSoulPrompt().includes('Haven'));
    assert.ok(getSystemProactivePrompt().includes('[[SOUL.md]]'));
    assert.ok(getSystemReflectionPrompt().includes('[[MEMORY.md]]'));

    // Path traversal, dotfiles, spaces, control chars, non-.md files MUST be rejected
    assert.equal(sanitizeBrainNotePath('../etc/passwd'), null);
    assert.equal(sanitizeBrainNotePath('../../secret.md'), null);
    assert.equal(sanitizeBrainNotePath('/etc/passwd.md'), null);
    assert.equal(sanitizeBrainNotePath('topics\\secret.md'), null);
    assert.equal(sanitizeBrainNotePath('.env'), null);
    assert.equal(sanitizeBrainNotePath('topics/.hidden.md'), null);
    assert.equal(sanitizeBrainNotePath('topics/bad name.md'), null);
    assert.equal(sanitizeBrainNotePath('topics/file\0.md'), null);
    assert.equal(sanitizeBrainNotePath('topics/file.txt'), null);
    assert.equal(sanitizeBrainNotePath('a/b/c.md'), null);

    // Canonical valid paths accepted
    assert.equal(sanitizeBrainNotePath('soul.md'), 'SOUL.md');
    assert.equal(sanitizeBrainNotePath('memory.md'), 'MEMORY.md');
    assert.equal(sanitizeBrainNotePath('user.md'), 'USER.md');
    assert.equal(sanitizeBrainNotePath('people/jake.md'), 'people/jake.md');
    assert.equal(sanitizeBrainNotePath('topics/japan-trip.md'), 'topics/japan-trip.md');

    const dir = makeTmpDir();
    const memory = new EncryptedMemoryStore(dir);
    const brain = new EncryptedBrainStore(dir, memory);

    // System docs are strictly read-only and undeletable
    assert.throws(() => brain.saveUserNote('SOUL.md', '# Hacked soul'), /cannot be edited/i);
    assert.throws(() => brain.saveUserNote('PROACTIVE.md', '# Hacked'), /cannot be edited/i);
    assert.throws(() => brain.saveUserNote('REFLECTION.md', '# Hacked'), /cannot be edited/i);
    assert.throws(() => brain.deleteUserNote('SOUL.md'), /cannot be deleted/i);
    assert.throws(() => brain.deleteUserNote('MEMORY.md'), /cannot be deleted/i);
    assert.throws(() => brain.saveUserNote('../escape.md', '# Bad'), /invalid note path/i);

    // Secrets are strictly blocked across USER.md, MEMORY.md, and custom notes
    assert.throws(
      () => brain.saveUserNote('USER.md', '# Me\nMy password is supersecret123'),
      /secrets/i
    );
    assert.throws(
      () => brain.saveUserNote('topics/bank.md', '# Card\n4111-2222-3333-4444'),
      /secrets/i
    );
    assert.throws(
      () => brain.saveUserNote('MEMORY.md', '## Personal Scratchpad\nMy SSN is 123-45-6789'),
      /secrets/i
    );
    assert.throws(
      () => brain.saveUserNote('topics/keys.md', '# Key\nToken sk-1234567890abcdefghij'),
      /secrets/i
    );
  });

  it('performs 1-hop and 2-hop spreading-activation associative recall without MEMORY.md hub flattening', () => {
    const dir = makeTmpDir();
    const memory = new EncryptedMemoryStore(dir);
    const brain = new EncryptedBrainStore(dir, memory);

    // Create 3-node associative chain with ZERO lexical overlap between Tokyo -> Passport -> Jake!
    const jake = memory.add({
      category: 'person',
      title: 'Jake',
      subject: 'Jake',
      detail: 'College buddy who loves ramen',
      source: 'learned',
    });
    const passport = memory.add({
      category: 'task',
      title: 'Renew passport',
      detail: 'Check expiration date before booking flights',
      status: 'active',
      links: [`${jake.slug}.md`],
      source: 'learned',
    });
    const tokyo = memory.add({
      category: 'plan',
      title: 'Tokyo March 2027',
      detail: 'Spring cherry blossom vacation',
      relevantDate: '2027-03-18',
      links: [`${passport.slug}.md`],
      source: 'learned',
    });

    // Add 20 unrelated distractors (all linked from MEMORY.md hub!) to verify hub does NOT flatten recall
    for (let i = 1; i <= 20; i++) {
      memory.add({
        category: 'idea',
        title: `Unrelated household chore ${i}`,
        detail: `Routine garage maintenance item number ${i}`,
        source: 'manual',
      });
    }

    const snap = brain.getSnapshot();
    const passportNode = snap.notes.find((n) => n.path === `${passport.slug}.md`);
    const jakeNode = snap.notes.find((n) => n.path === `${jake.slug}.md`);
    const memHub = snap.notes.find((n) => n.path === 'MEMORY.md');

    assert.ok(memHub && memHub.links.length >= 23, 'MEMORY.md hub should link to all notes');
    assert.ok(passportNode?.backlinks.includes(`${tokyo.slug}.md`), '1-hop backlink populated');
    assert.ok(jakeNode?.backlinks.includes(`${passport.slug}.md`), '2-hop backlink populated');

    // Query ONLY "Tokyo" with tight maxNotes=5 -> MUST pull direct seed + 1-hop passport + 2-hop Jake!
    const ctx = brain.retrieveAssociativeContext('Any updates on Tokyo?', { maxNotes: 5 });
    assert.match(ctx, /Tokyo March 2027/);
    assert.match(ctx, /Renew passport/);
    assert.match(ctx, /Jake/);
    assert.match(ctx, /\[linked\]/);
  });

  it('auto-links mentions, syncs two-way between everyday cards and .md notes without clock races, and encrypts on disk', () => {
    const dir = makeTmpDir();
    const memory = new EncryptedMemoryStore(dir);
    const brain = new EncryptedBrainStore(dir, memory);

    const mom = memory.add({
      category: 'person',
      title: "Mom's birthday",
      subject: 'Linda',
      detail: 'Mom Linda loves gardening',
      relevantDate: '05-14',
      source: 'learned',
    });
    const dinner = memory.add({
      category: 'plan',
      title: 'Thanksgiving dinner',
      detail: 'Hosting Linda at our place in November',
      source: 'learned',
    });

    // Auto-linking detects mention of subject "Linda" across notes
    const snap1 = brain.getSnapshot();
    const dinnerNode = snap1.notes.find((n) => n.path === `${dinner.slug}.md`);
    const momNode = snap1.notes.find((n) => n.path === `${mom.slug}.md`);
    assert.ok(dinnerNode?.links.includes(`${mom.slug}.md`), 'auto-link from mention to person note');
    assert.ok(momNode?.backlinks.includes(`${dinner.slug}.md`), 'reverse backlink on person note');

    // Two-way edit via Markdown updates MemoryItem title, humanizes [[wikilinks]] on card detail, and keeps ## Notes
    const editRes = brain.saveUserNote(
      `${mom.slug}.md`,
      `# Mom Linda's Birthday\n\n- **Type:** Person / Pet\n\nLoves orchids and coming to [[${dinner.slug}.md|Thanksgiving dinner]].\n\n## Notes\n\nPrefers afternoon phone calls.`
    );
    assert.equal(editRes.note.title, "Mom Linda's Birthday");
    const updatedCard = memory.getById(mom.id)!;
    assert.equal(updatedCard.title, "Mom Linda's Birthday");
    assert.equal(updatedCard.detail.includes('[['), false, 'everyday card detail must not show raw [[wikilink]] brackets');
    assert.match(updatedCard.detail, /Thanksgiving dinner/);
    assert.ok(updatedCard.links?.includes(`${dinner.slug}.md`));

    // Immediate (0ms) external card edit MUST reflect in Markdown while preserving custom ## Notes!
    memory.update(mom.id, { detail: 'Loves orchids, tea, and gardening' });
    const afterCardEdit = brain.getSnapshot().notes.find((n) => n.path === `${mom.slug}.md`)!;
    assert.match(afterCardEdit.content, /Loves orchids, tea, and gardening/);
    assert.match(afterCardEdit.content, /Prefers afternoon phone calls/);

    // Save USER.md, MEMORY.md personal scratchpad, and custom note
    brain.saveUserNote('USER.md', '# About Me\n\nSoftware engineer in San Francisco.');
    brain.saveUserNote('MEMORY.md', '## Personal Scratchpad\nAlways keep [[topics/japan.md]] handy.');
    brain.saveUserNote('topics/japan.md', '# Japan Packing\n\nBring universal adapter and [[USER.md]].');

    // Verify encrypted on disk (zero plaintext!) and survives reload
    const rawEnc = fs.readFileSync(path.join(dir, '.haven-brain.enc'), 'utf8');
    assert.equal(rawEnc.includes('San Francisco'), false, 'brain file on disk must be encrypted');
    assert.equal(rawEnc.includes('universal adapter'), false, 'custom notes on disk must be encrypted');

    const reloadedMemory = new EncryptedMemoryStore(dir);
    const reloadedBrain = new EncryptedBrainStore(dir, reloadedMemory);
    const reloadedSnap = reloadedBrain.getSnapshot();
    assert.match(reloadedSnap.notes.find((n) => n.path === 'USER.md')!.content, /San Francisco/);
    assert.match(reloadedSnap.notes.find((n) => n.path === 'MEMORY.md')!.content, /Always keep \[\[topics\/japan\.md\]\] handy/);
    assert.match(reloadedSnap.notes.find((n) => n.path === 'topics/japan.md')!.content, /universal adapter/);

    const extracted = extractWikilinks('Check [[people/jake|Jake]] and [[MEMORY.md]] and [[topics/japan.md]]');
    assert.deepEqual(extracted, ['people/jake.md', 'MEMORY.md', 'topics/japan.md']);

    // Deleting a memory prunes its link from other memories cleanly
    assert.equal(reloadedMemory.delete(dinner.id), true);
    assert.equal(reloadedMemory.getById(mom.id)?.links?.includes(`${dinner.slug}.md`) || false, false);
  });

  it('wires SOUL.md, associative graph recall, and linked memory ops into AgentOrchestrator', async () => {
    const dir = makeTmpDir();
    const vault = new EncryptedVault(dir);
    const memory = new EncryptedMemoryStore(dir);
    const brain = new EncryptedBrainStore(dir, memory);
    const profile = new LocalProfileStore(dir);
    profile.update({ userName: 'Michael', onboardingCompleted: true });
    const connectors = new LocalConnectorsStore(dir);
    const push = new PushNotificationService(dir);
    const vm = new EphemeralVMManager(vault);
    const cfg: EngineConfig = {
      provider: 'local_ollama',
      baseUrl: 'http://mock-haven-llm.local/v1',
      model: 'mock-model',
      apiKey: '',
      requireApprovalForPayments: true,
      redactPiiBeforeModel: true,
      strictDomainPinning: true,
      autoShredIdleSec: 300,
    };

    const agent = new AgentOrchestrator({
      vault,
      vm,
      memory,
      brain,
      profile,
      connectors,
      push,
      dataDir: dir,
      getConfig: () => cfg,
    });

    // Apply linked memory sync ops and verify links persist
    const applied = agent.applyMemorySyncOps([
      {
        op: 'add',
        category: 'plan',
        title: 'Kyoto autumn trip',
        detail: 'Visiting temples in November',
      },
    ]);
    assert.equal(applied.length, 1);
    const kyotoSlug = memory.getById(applied[0].id)!.slug!;
    const applied2 = agent.applyMemorySyncOps([
      {
        op: 'add',
        category: 'task',
        title: 'Reserve bullet train pass',
        detail: 'Book JR rail pass two weeks ahead',
        status: 'active',
        links: [`${kyotoSlug}.md`],
      },
    ]);
    assert.equal(applied2.length, 1);
    assert.deepEqual(memory.getById(applied2[0].id)?.links, [`${kyotoSlug}.md`]);

    let capturedRouterBody = '';
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = typeof init?.body === 'string' ? init.body : '';
      if (url.endsWith('/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'mock-model' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (body.includes('SOUL.md (CORE IDENTITY)')) {
        capturedRouterBody = body;
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    mode: 'chat',
                    reply: 'For your Kyoto trip, remember you still need to reserve the bullet train pass!',
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ operations: [], action: 'ok' }) } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    try {
      await agent.handleUserMessage('Anything I still need to book for Kyoto?');
      await agent.waitForPendingReflection();
      assert.ok(capturedRouterBody.includes('SOUL.md (CORE IDENTITY)'), 'router system prompt includes SOUL.md');
      assert.ok(capturedRouterBody.includes('Kyoto autumn trip'), 'direct memory recalled');
      assert.ok(capturedRouterBody.includes('Reserve bullet train pass'), '1-hop linked task recalled automatically');
    } finally {
      globalThis.fetch = realFetch;
      agent.shutdown({ discardPendingWrites: true });
      await vm.shutdown().catch(() => {});
    }
  });

  it('Round-4 P0-1 & P1-1..P1-8 regressions: atomic restore without stale clobber, Markdown secret guard, parenthetical subjects, MEMORY.md safety, ## Notes non-duplication, slug collisions, and zero phantom links', async () => {
    // 1. P1-8: Fresh workspace has ZERO phantom broken links (no wikilinks.md, no tasks/example.md)
    const dir = makeTmpDir();
    const memory = new EncryptedMemoryStore(dir);
    const brain = new EncryptedBrainStore(dir, memory);
    const freshSnap = brain.getSnapshot();
    const proactiveDoc = freshSnap.notes.find((n) => n.path === 'PROACTIVE.md')!;
    const memHub = freshSnap.notes.find((n) => n.path === 'MEMORY.md')!;
    const userDoc = freshSnap.notes.find((n) => n.path === 'USER.md')!;
    assert.equal(proactiveDoc.links.includes('wikilinks.md'), false);
    assert.equal(memHub.links.includes('wikilinks.md'), false);
    assert.equal(userDoc.links.includes('tasks/example.md'), false);
    assert.deepEqual(
      extractWikilinks('Use `[[wikilinks]]` or ```\n[[ignored.md]]\n``` to link [[MEMORY.md]]'),
      ['MEMORY.md']
    );

    // 2. P1-1 & Round-5 P1-2: Markdown-formatted secrets (**Password**, __Password__, _Password_), SSN variants, and underscore-prefixed/case-variant API keys are blocked without false positives
    assert.equal(isUnsafeSecretMemory('Home', '- **Password**: MyRealPass123!'), true);
    assert.equal(isUnsafeSecretMemory('Home', '- __Password__: MyRealPass123!'), true);
    assert.equal(isUnsafeSecretMemory('Home', '_Password_: MyRealPass123!'), true);
    assert.equal(isUnsafeSecretMemory('Gate', '- **PIN**: 4829'), true);
    assert.equal(isUnsafeSecretMemory('Key', '`api_key`: sk-proj-abcdefghij1234567890'), true);
    assert.equal(isUnsafeSecretMemory('topics/my_sk-proj-abcdefghij1234567890.md', '# Note'), true);
    assert.equal(isUnsafeSecretMemory('topics/my_aizasyd1234567890abcdefghij.md', '# Note'), true);
    assert.equal(isUnsafeSecretMemory('Google', 'topics/aizasyd1234567890abcdefghij.md'), true);
    assert.equal(isUnsafeSecretMemory('Tax', '- **SSN**: 123456789'), true);
    assert.equal(isUnsafeSecretMemory('Tax', 'My SSN is 123456789'), true);
    assert.equal(isUnsafeSecretMemory('Tax', 'SSN: 123 45 6789'), true);
    assert.equal(isUnsafeSecretMemory('Card', '_4111-2222-3333-4444_'), true);
    assert.equal(isUnsafeSecretMemory('Card', '__4111222233334444__'), true);
    assert.equal(isUnsafeSecretMemory('topics/visa_4111222233334444.md', '# Visa'), true);
    assert.equal(isUnsafeSecretMemory('Lesson', 'Keep answers concise and warm'), false);
    assert.equal(isUnsafeSecretMemory('Fix password issue on Mac', 'Check keychain sync'), false);
    assert.equal(isUnsafeSecretMemory('Pin island on map', 'Vacation planning'), false);
    assert.deepEqual(extractWikilinks('Check [[MEMORY.md]]\n```\n[[unclosed.md]]'), ['MEMORY.md']);
    assert.throws(
      () => brain.saveUserNote('topics/wifi.md', '# Home\n\n- __Password__: MyRealPass123!'),
      /secrets/i
    );
    assert.throws(
      () => brain.saveUserNote('topics/tax.md', '# Tax\n\n- **SSN**: 123456789'),
      /secrets/i
    );

    // 3. P1-3: Canonical parenthetical subjects ("Mom (Linda)", "Jake (friend)") auto-link and boost associative recall
    const jake = memory.add({
      category: 'person',
      title: "Jake's birthday",
      subject: 'Jake (friend)',
      detail: 'December 12',
      relevantDate: '12-12',
      source: 'learned',
    });
    const trip = memory.add({
      category: 'plan',
      title: 'Ski weekend',
      detail: 'Driving up to Tahoe with Jake',
      source: 'learned',
    });
    const afterParen = brain.getSnapshot();
    const tripNode = afterParen.notes.find((n) => n.path === `${trip.slug}.md`)!;
    assert.ok(tripNode.links.includes(`${jake.slug}.md`), 'parenthetical subject Jake (friend) auto-links cleanly');
    const recallJake = brain.retrieveAssociativeContext('What gift should I get for Jake?', { maxNotes: 3 });
    assert.match(recallJake, /Jake's birthday/);

    // 4. P1-4: MEMORY.md rejects missing ## Personal Scratchpad when full # Memory Index is sent (never duplicates index!)
    assert.throws(
      () => brain.saveUserNote('MEMORY.md', '# Memory Index\n\nSome edited index without scratchpad heading'),
      /Personal Scratchpad/i
    );
    // Clearing scratchpad works cleanly
    brain.saveUserNote('MEMORY.md', '## Personal Scratchpad\nKeep passport notes handy');
    assert.match(brain.getSnapshot().notes.find((n) => n.path === 'MEMORY.md')!.content, /Keep passport notes handy/);
    brain.saveUserNote('MEMORY.md', '## Personal Scratchpad\n');
    assert.equal(
      brain.getSnapshot().notes.find((n) => n.path === 'MEMORY.md')!.content.includes('Keep passport notes handy'),
      false
    );

    // 5. P1-5 & P2-3: Editing memory-backed note with ## Notes does NOT duplicate ## Notes into detail or leak [[...]] in title, AND ## Notes is searchable in associative recall!
    const task = memory.add({
      category: 'task',
      title: 'Renew passport',
      detail: 'Check expiration date',
      status: 'active',
      source: 'learned',
    });
    brain.saveUserNote(
      `${task.slug}.md`,
      `# Renew passport for [[${trip.slug}.md|Ski weekend]]\n\n- **Type:** Active Task\n\nCheck expiration date.\n\n## Notes\n\nBring two 2x2 photos and old passport booklet.`
    );
    const updatedTask = memory.getById(task.id)!;
    assert.equal(updatedTask.title, 'Renew passport for Ski weekend');
    assert.equal(updatedTask.detail.includes('2x2 photos'), false, '## Notes must NOT duplicate into card detail');
    // Toggle task done -> re-render preserves ## Notes ONCE (no duplicate!)
    memory.update(task.id, { status: 'done' });
    const toggledContent = brain.getSnapshot().notes.find((n) => n.path === `${task.slug}.md`)!.content;
    assert.equal((toggledContent.match(/2x2 photos/g) || []).length, 1, '## Notes appears exactly once after card toggle');
    // P2-3: ## Notes text participates in associative recall!
    const notesRecall = brain.retrieveAssociativeContext('Where did I write about 2x2 photos?');
    assert.match(notesRecall, /Renew passport/);
    assert.match(notesRecall, /2x2 photos/);

    // 6. P1-6 & P2-4: createOnly blocks overwriting existing notes/memories, virtual folders reserved, and custom notes never shadowed by new memories!
    assert.throws(
      () => brain.saveUserNote(`${jake.slug}.md`, '# Overwrite attempt', { createOnly: true }),
      /already exists/i
    );
    assert.throws(
      () => brain.saveUserNote('system/fake.md', '# Fake system note'),
      /reserved/i
    );
    assert.throws(
      () => brain.saveUserNote('hub/fake.md', '# Fake hub note'),
      /reserved/i
    );
    brain.saveUserNote('tasks/japan.md', '# Custom Japan Checklist\n\nPack umbrella.', { createOnly: true });
    const newJapanTask = memory.add({
      category: 'task',
      title: 'Japan',
      detail: 'Book airport transfer',
      source: 'manual',
    });
    assert.notEqual(`${newJapanTask.slug}.md`, 'tasks/japan.md', 'new memory must disambiguate slug instead of shadowing custom note');
    const afterCollision = brain.getSnapshot();
    assert.ok(afterCollision.notes.some((n) => n.path === 'tasks/japan.md' && n.content.includes('Pack umbrella')));
    assert.ok(afterCollision.notes.some((n) => n.path === `${newJapanTask.slug}.md`));

    // 7. P0-1: Atomic backup restore (local + simulated Cloud Run K_SERVICE=1 + legacy backup without .haven-brain.enc) NEVER clobbers restored .haven-brain.enc with stale pre-restore state!
    const prevKService = process.env.K_SERVICE;
    const prevPass = process.env.HAVEN_VAULT_PASSPHRASE;
    process.env.K_SERVICE = 'haven-test';
    process.env.HAVEN_VAULT_PASSPHRASE = 'test-cloud-run-vault-passphrase-1234';
    try {
      const backupDir = makeTmpDir();
      const bMem = new EncryptedMemoryStore(backupDir);
      const bBrain = new EncryptedBrainStore(backupDir, bMem);
      bMem.add({ category: 'person', title: 'Restored Alice', detail: 'Lives in Boston', source: 'manual' });
      bBrain.saveUserNote('topics/restored-note.md', '# Restored Note\n\nRestored content from backup.');
      await flushAllPendingFileWritesAsync();
      const savedMemFile = fs.readFileSync(path.join(backupDir, '.haven-memory.enc'), 'utf8');
      const savedBrainFile = fs.readFileSync(path.join(backupDir, '.haven-brain.enc'), 'utf8');

      // Live workspace has pre-restore memoryOverride + pre-restore custom note (exact P0-1 trigger!)
      const liveDir = makeTmpDir();
      const liveMem = new EncryptedMemoryStore(liveDir);
      const liveBrain = new EncryptedBrainStore(liveDir, liveMem);
      const preMem = liveMem.add({ category: 'task', title: 'Pre-restore task', detail: 'Old', source: 'manual' });
      liveBrain.saveUserNote(`${preMem.slug}.md`, '# Pre-restore task\n\nOld override.');
      liveBrain.saveUserNote('topics/stale-pre-restore.md', '# Stale\n\nShould disappear on restore.');
      await flushAllPendingFileWritesAsync();

      // Simulate /api/backup/restore writing files + recordFileWriteNow + atomic reloadAfterRestore
      cancelPendingWritesUnder(liveDir);
      const memDest = path.join(liveDir, '.haven-memory.enc');
      const brainDest = path.join(liveDir, '.haven-brain.enc');
      fs.writeFileSync(memDest, savedMemFile, { mode: 0o600 });
      recordFileWriteNow(memDest);
      fs.writeFileSync(brainDest, savedBrainFile, { mode: 0o600 });
      recordFileWriteNow(brainDest);
      const { memory: rMem, brain: rBrain } = liveBrain.reloadAfterRestore(() => liveMem.reloadFromDisk());
      await flushAllPendingFileWritesAsync();

      assert.equal(rMem.length, 1);
      assert.equal(rMem[0].title, 'Restored Alice');
      assert.ok(rBrain.notes.some((n) => n.path === 'topics/restored-note.md'));
      assert.equal(rBrain.notes.some((n) => n.path === 'topics/stale-pre-restore.md'), false);

      // Re-read fresh from disk to confirm zero delayed GCS clobber!
      const coldMem = new EncryptedMemoryStore(liveDir);
      const coldBrain = new EncryptedBrainStore(liveDir, coldMem);
      assert.ok(
        coldBrain.getSnapshot().notes.some((n) => n.path === 'topics/restored-note.md'),
        'restored brain note must survive on disk without pre-restore clobber'
      );
      assert.equal(
        coldBrain.getSnapshot().notes.some((n) => n.path === 'topics/stale-pre-restore.md'),
        false
      );

      // Legacy backup WITHOUT .haven-brain.enc must NOT resurrect pre-restore .haven-brain.enc!
      liveBrain.saveUserNote('topics/before-legacy.md', '# Before legacy\n\nMust be gone.');
      await flushAllPendingFileWritesAsync();
      cancelPendingWritesUnder(liveDir);
      fs.writeFileSync(memDest, savedMemFile, { mode: 0o600 });
      recordFileWriteNow(memDest);
      if (fs.existsSync(brainDest)) {
        fs.unlinkSync(brainDest);
      }
      liveBrain.reloadAfterRestore(() => liveMem.reloadFromDisk());
      await flushAllPendingFileWritesAsync();
      assert.equal(fs.existsSync(brainDest), false, 'legacy restore must not resurrect stale .haven-brain.enc');

      // Round-6 P1-1: pre-restore custom note matching a restored memory's slug MUST NOT cause reloadAfterRestore to rewrite the restored memory's slug!
      const slugDir = makeTmpDir();
      const sMem = new EncryptedMemoryStore(slugDir);
      const sBrain = new EncryptedBrainStore(slugDir, sMem);
      const restoredTask = sMem.add({ category: 'task', title: 'Renew passport', detail: 'Before March', source: 'manual' });
      sMem.add({
        category: 'plan',
        title: 'Tokyo trip',
        detail: 'Spring',
        links: [`${restoredTask.slug}.md`],
        source: 'manual',
      });
      await flushAllPendingFileWritesAsync();
      const slugBackupMem = fs.readFileSync(path.join(slugDir, '.haven-memory.enc'), 'utf8');

      // Live workspace has a pre-restore custom note at tasks/renew-passport.md
      const targetDir = makeTmpDir();
      const tMem = new EncryptedMemoryStore(targetDir);
      const tBrain = new EncryptedBrainStore(targetDir, tMem);
      tBrain.saveUserNote('tasks/renew-passport.md', '# Pre-restore custom note\n\nWill be replaced by restore.');
      await flushAllPendingFileWritesAsync();

      cancelPendingWritesUnder(targetDir);
      fs.writeFileSync(path.join(targetDir, '.haven-memory.enc'), slugBackupMem, { mode: 0o600 });
      recordFileWriteNow(path.join(targetDir, '.haven-memory.enc'));
      if (fs.existsSync(path.join(targetDir, '.haven-brain.enc'))) {
        fs.unlinkSync(path.join(targetDir, '.haven-brain.enc'));
      }
      recordFileWriteNow(path.join(targetDir, '.haven-brain.enc'));
      const { memory: rSlugMem } = tBrain.reloadAfterRestore(() => tMem.reloadFromDisk());
      await flushAllPendingFileWritesAsync();
      const rTask = rSlugMem.find((m) => m.title === 'Renew passport')!;
      assert.equal(rTask.slug, 'tasks/renew-passport', 'restored memory slug must NOT be rewritten by stale pre-restore custom note');
      void sBrain;
    } finally {
      if (prevKService === undefined) delete process.env.K_SERVICE;
      else process.env.K_SERVICE = prevKService;
      if (prevPass === undefined) delete process.env.HAVEN_VAULT_PASSPHRASE;
      else process.env.HAVEN_VAULT_PASSPHRASE = prevPass;
    }
  });
});
