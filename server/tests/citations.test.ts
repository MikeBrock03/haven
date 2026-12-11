import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { AgentOrchestrator, fetchCleanNewsFeedFastPath } from '../src/agentOrchestrator.js';
import { EncryptedBrainStore } from '../src/brainStore.js';
import {
  attachFallbackInlineCitations,
  buildCitedReplyFromCatalog,
  buildDirectNewsCitedMessage,
  buildSourcesFromPages,
  extractSourcesFromGroqExecutedTools,
  getFriendlyPublisherName,
  isCheckableFactualSentence,
  isVerifiablePublicFactQuery,
  sanitizeCitationUrl,
  sanitizeExternalLocationLabel,
  sanitizeMessageCitations,
} from '../src/citations.js';
import {
  extractDisplayDomainFromUrl,
  extractFaviconDomain,
  formatCitationSiteName,
  getDeduplicatedPillSources,
  getFaviconUrls,
  getFriendlySiteName,
  getSiteMonogram,
  isSafeExternalCitationUrl,
} from '../../client/src/utils/citationSite.ts';
import { LocalConnectorsStore } from '../src/connectors.js';
import { encryptAesGcmJson, flushAllPendingFileWritesAsync } from '../src/cryptoHelper.js';
import {
  runGroqBrowserSearch,
  synthesizeCitedWebAnswer,
  verifyCorrectionWithWebResults,
} from '../src/llmProviders.js';
import { EncryptedMemoryStore } from '../src/memoryStore.js';
import { LocalProfileStore } from '../src/profileStore.js';
import { PushNotificationService } from '../src/pushService.js';
import type { ChatMessage, EngineConfig } from '../src/types.js';
import { EncryptedVault } from '../src/vault.js';
import type { EphemeralVMManager } from '../src/vmManager.js';

const tmpDirs: string[] = [];
const activeAgents: AgentOrchestrator[] = [];
const originalFetch = globalThis.fetch;

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haven-citations-'));
  tmpDirs.push(dir);
  return dir;
}

function makeGroqConfig(overrides?: Partial<EngineConfig>): EngineConfig {
  return {
    provider: 'private_vpc',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'qwen/qwen3.8-27b',
    apiKey: 'gsk_test_key_only',
    redactPiiBeforeModel: true,
    requireApprovalForPayments: true,
    strictDomainPinning: true,
    autoShredIdleSec: 300,
    ...overrides,
  };
}

function makeStubVm(): EphemeralVMManager {
  const vm = {
    onStateChange: () => () => {},
    setSilent: () => {},
    setForceEphemeral: () => {},
    setStatus: () => {},
    isRunning: () => false,
    getState: () => ({
      vmId: null,
      status: 'sleeping',
      region: 'local',
      isolationType: 'test',
      bootedAt: null,
      idleSecondsRemaining: null,
      currentUrl: null,
      currentTitle: null,
      activeDomains: [],
      memoryWipedCount: 0,
      lastFrame: null,
    }),
    shred: async () => {},
    ensureBooted: async () => {},
  };
  return vm as unknown as EphemeralVMManager;
}

function createTestAgent(config = makeGroqConfig()) {
  const dir = makeTmpDir();
  const vault = new EncryptedVault(dir);
  const connectors = new LocalConnectorsStore(dir);
  const profile = new LocalProfileStore(dir);
  profile.update({ userName: 'Michael', assistantName: 'Haven', onboardingCompleted: true, timeZone: 'America/Los_Angeles' });
  const memory = new EncryptedMemoryStore(dir);
  const brain = new EncryptedBrainStore(dir, memory, profile);
  const push = new PushNotificationService(dir);
  const vm = makeStubVm();
  const agent = new AgentOrchestrator({
    dataDir: dir,
    vault,
    connectors,
    profile,
    memory,
    brain,
    push,
    vm,
    getConfig: () => config,
  });
  activeAgents.push(agent);
  return { dir, vault, connectors, profile, memory, brain, agent };
}

afterEach(async () => {
  globalThis.fetch = originalFetch;
  while (activeAgents.length) {
    try {
      activeAgents.pop()!.shutdown({ discardPendingWrites: true });
    } catch {
      // ignore
    }
  }
  await flushAllPendingFileWritesAsync().catch(() => {});
  while (tmpDirs.length) {
    const dir = tmpDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe('Inline source citations — URL safety, extraction, alignment & guardrails', () => {
  it('strictly blocks unsafe schemes, private/local hosts, credentials, punycode, shorteners, high-abuse TLDs, and SERPs', () => {
    const blocked = [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'http://localhost:3000/secret',
      'http://127.0.0.1/admin',
      'http://169.254.169.254/latest/meta-data/',
      'http://192.168.1.1/router',
      'https://[::1]/secret',
      'https://user:pass@www.irs.gov/retirement',
      'https://xn--pple-43d.com/support',
      'https://bit.ly/3xSecret',
      'https://claim-reward.xyz/verify',
      'https://www.google.com/search?q=roth+ira',
      'https://search.brave.com/search?q=weather',
      'https://duckduckgo.com/?q=scores',
      'https://www.irs.gov/path?token=[SEALED::abc]',
    ];
    for (const bad of blocked) {
      assert.equal(sanitizeCitationUrl(bad), null, `Expected unsafe citation URL to be blocked: ${bad}`);
    }

    const cleaned = sanitizeCitationUrl(
      'https://www.irs.gov/newsroom/401k-limit-increases-to-24500-for-2026?id=42&utm_source=test&fbclid=xyz'
    );
    assert.equal(
      cleaned,
      'https://www.irs.gov/newsroom/401k-limit-increases-to-24500-for-2026?id=42',
      'Should preserve legitimate URL and query params while stripping tracking noise'
    );
  });

  it('extracts verified sources from all Groq executed_tools formats and resolves Harmony cursor citations', () => {
    const executedTools = [
      {
        type: 'browser_search',
        search_results: {
          results: [
            {
              title: '401(k) limit increases for 2026; IRA limit increases to $7,500',
              url: 'https://www.irs.gov/newsroom/2026-retirement-limits?utm_medium=social',
              content: 'The IRA annual contribution limit for 2026 increases to $7,500, with a $1,100 catch-up for age 50 and older.',
            },
            {
              title: 'Suspicious shortener',
              url: 'https://bit.ly/fake-irs',
              content: 'Should never be included',
            },
          ],
        },
      },
      {
        type: 'browser.open',
        arguments: JSON.stringify({ id: 2, url: 'https://www.fidelity.com/learning-center/smart-money/ira-contribution-limits' }),
        output:
          '[2] IRA contribution limits for 2026 (https://www.fidelity.com/learning-center/smart-money/ira-contribution-limits)\nL0: For 2026, you can contribute up to $7,500 to an IRA ($8,600 if 50 or older).',
      },
    ];

    const extracted = extractSourcesFromGroqExecutedTools(executedTools);
    assert.equal(extracted.sources.length, 2, 'Should keep both valid public sources and drop bit.ly');
    assert.equal(extracted.sources[0].publisher, 'IRS');
    assert.equal(extracted.sources[1].publisher, 'Fidelity');
    assert.equal(extracted.cursorMap.get('2')?.domain, 'fidelity.com');

    const rawReply =
      'For 2026, the Roth IRA contribution limit is **$7,500** if you are under 50【1†L1-L3】【2†L0】. If you are 50 or older, the catch-up brings the total to **$8,600**【2†L0】.\n\nWant me to check income phase-out limits too?【1†L5】';

    const cited = buildCitedReplyFromCatalog({
      rawText: rawReply,
      sources: extracted.sources,
      cursorMap: extracted.cursorMap,
    });

    assert.doesNotMatch(cited.text, /【|】|\[S?\d+\]/, 'Final text must contain zero raw citation brackets');
    assert.equal(cited.citations?.length, 2);
    assert.equal(cited.citationMarks?.length, 2, 'Question at the end must NOT receive a citation mark');

    // Mark 1 should sit right AFTER the first sentence's period and group BOTH sources into one circle!
    const m1 = cited.citationMarks![0];
    assert.equal(cited.text.slice(m1.charOffset - 9, m1.charOffset), 'under 50.');
    assert.deepEqual(m1.citationIds, ['1', '2']);

    // Mark 2 should sit right AFTER the second sentence's period!
    const m2 = cited.citationMarks![1];
    assert.equal(cited.text.slice(m2.charOffset - 11, m2.charOffset), '**$8,600**.');
    assert.deepEqual(m2.citationIds, ['2']);
  });

  it('strips unverified hallucinated markdown URLs and unmapped [S99] tags without fabricating citations', () => {
    const sources = buildSourcesFromPages([
      {
        url: 'https://www.tsa.gov/travel/security-screening/liquids-aerosols-gels-rule',
        title: 'Liquids, Aerosols, and Gels Rule',
        text: 'You are allowed to bring a quart-sized bag of liquids limited to 3.4 ounces (100 milliliters) or less per item.',
      },
    ]);

    const raw =
      'TSA allows carry-on liquids up to **3.4 ounces (100 ml)** per container [S1] [S99]. Check [Fake Source](https://evil-madeup.example.com/fake) for details.';

    const cited = buildCitedReplyFromCatalog({
      rawText: raw,
      sources,
      allowFallbackMatching: false,
    });

    assert.doesNotMatch(cited.text, /\[S\d+\]|https:\/\/evil-madeup/, 'Unverified links and tags must be stripped');
    assert.equal(cited.citations?.length, 1);
    assert.equal(cited.citations![0].domain, 'tsa.gov');
    assert.equal(cited.citationMarks?.length, 1);
    assert.equal(cited.text.slice(cited.citationMarks![0].charOffset - 14, cited.citationMarks![0].charOffset), 'per container.');
  });

  it('attaches fallback inline citations ONLY to checkable factual sentences (skipping lead-ins and closing questions)', () => {
    const sources = buildSourcesFromPages([
      {
        url: 'https://www.mayoclinic.org/drugs-supplements/ibuprofen-oral-route/description/drg-20070602',
        title: 'Ibuprofen (Oral Route) Proper Use',
        text: 'For adults, the typical over-the-counter maximum daily dose of ibuprofen is 1,200 mg per day unless directed otherwise by a doctor; prescription maximum is 3,200 mg.',
      },
    ]);

    const clean = [
      'Here is the standard guidance for adults:',
      '',
      '- **Over-the-counter max:** Most adults should stay at or below **1,200 mg** of ibuprofen per day unless a doctor advises more.',
      '- **Prescription max:** Under a doctor’s supervision, the upper prescription limit can reach **3,200 mg** per day.',
      '',
      'Want me to check potential interactions with anything else you take?',
    ].join('\n');

    const cited = attachFallbackInlineCitations(clean, sources);
    assert.equal(cited.citations?.length, 1);
    assert.equal(cited.citations![0].publisher, 'Mayo Clinic');
    assert.equal(cited.citationMarks?.length, 2, 'Only the two factual bullets should get inline citation circles');
    assert.equal(
      cited.text.slice(cited.citationMarks![0].charOffset - 13, cited.citationMarks![0].charOffset),
      'advises more.'
    );
    assert.equal(
      cited.text.slice(cited.citationMarks![1].charOffset - 10, cited.citationMarks![1].charOffset),
      'g** per day.'.slice(2)
    );
    assert.equal(isCheckableFactualSentence('Here is the standard guidance for adults:'), false);
    assert.equal(isCheckableFactualSentence('Want me to check potential interactions?'), false);
  });

  it('builds direct RSS headlines with exact per-bullet article links and zero circle on the lead-in line', () => {
    const cited = buildDirectNewsCitedMessage({
      sourceName: 'NPR News',
      dateLabel: 'Tuesday, Dec 8',
      fallbackSiteUrl: 'https://www.npr.org',
      items: [
        {
          title: 'Fed holds interest rates steady',
          description: 'Officials signaled patience after inflation cooled.',
          link: 'https://www.npr.org/2026/12/08/fed-rates?utm_campaign=rss',
        },
        {
          title: 'Winter storm sweeps Midwest',
          description: 'Blizzard warnings affect five states.',
          link: 'https://www.npr.org/2026/12/08/winter-storm',
        },
      ],
    });

    assert.equal(cited.citations?.length, 2);
    assert.equal(cited.citations![0].url, 'https://www.npr.org/2026/12/08/fed-rates');
    assert.equal(cited.citations![1].url, 'https://www.npr.org/2026/12/08/winter-storm');
    assert.equal(cited.citationMarks?.length, 2);
    assert.equal(cited.text.slice(cited.citationMarks![0].charOffset - 7, cited.citationMarks![0].charOffset), 'cooled.');
    assert.equal(cited.text.slice(cited.citationMarks![1].charOffset - 7, cited.citationMarks![1].charOffset), 'states.');
  });

  it('classifies concrete checkable public facts accurately while sparing casual chat, personal apps, drafting, and explainers', () => {
    // Should auto-verify (checkable external facts)
    assert.equal(isVerifiablePublicFactQuery("What's the 2026 Roth IRA contribution limit?"), true);
    assert.equal(isVerifiablePublicFactQuery('What is the TSA liquid limit for carry-on bags?'), true);
    assert.equal(isVerifiablePublicFactQuery('How much ibuprofen can an adult take in a day?'), true);
    assert.equal(isVerifiablePublicFactQuery('What is normal blood pressure for an adult?'), true);
    assert.equal(isVerifiablePublicFactQuery('Who won the 2025 Nobel Prize in Physics?'), true);
    assert.equal(isVerifiablePublicFactQuery('When was the Golden Gate Bridge opened?'), true);
    assert.equal(isVerifiablePublicFactQuery('How many calories are in a medium banana?'), true);

    // Must NOT trigger auto-verify (casual, personal, drafting, advice, simple explainers, math)
    assert.equal(isVerifiablePublicFactQuery('Help me write a warm thank-you text to my neighbor for soup'), false);
    assert.equal(isVerifiablePublicFactQuery('Can you explain in simple words what a deductible vs copay is?'), false);
    assert.equal(isVerifiablePublicFactQuery('What is my 401(k) balance at Vanguard?'), false);
    assert.equal(isVerifiablePublicFactQuery('Check my inbox for any email from Sarah'), false);
    assert.equal(isVerifiablePublicFactQuery('Remind me to call Mom Sunday at 3pm'), false);
    assert.equal(isVerifiablePublicFactQuery('Give me a quick dinner recipe for salmon'), false);
    assert.equal(isVerifiablePublicFactQuery('Tell me a joke'), false);
    assert.equal(isVerifiablePublicFactQuery('What is 15% of 84?'), false);
    assert.equal(isVerifiablePublicFactQuery('yes'), false);
  });

  it('redacts PII BEFORE slicing citation snippets and strips tampered citations on disk reload', () => {
    const { dir, vault, agent } = createTestAgent();
    vault.upsertEntry({
      label: 'Personal Info',
      vaultRef: 'vault://personal_info',
      pinnedDomains: ['example.com'],
      fields: { ssn: '123-45-6789' },
    });

    const longTextWithTailSecret = `${'A'.repeat(210)} SSN 123-45-6789 end`;
    const sources = buildSourcesFromPages(
      [
        {
          url: 'https://www.irs.gov/help/topic',
          title: 'IRS Topic',
          snippet: longTextWithTailSecret,
        },
      ],
      (val) => vault.redactTextForModel(val, { silent: true }).redacted
    );
    assert.doesNotMatch(sources[0].snippet || '', /123-45-6789|REDACTED|SEALED/, 'Secret must be redacted before slicing');

    // Write a persisted messages file containing one valid citation + one tampered javascript: URL + one out-of-bounds mark
    const persisted: ChatMessage[] = [
      {
        id: 'msg-cit-1',
        sender: 'haven',
        kind: 'text',
        timestamp: new Date().toISOString(),
        text: 'The 2026 IRA limit is $7,500.',
        citations: [
          { id: '1', url: 'https://www.irs.gov/newsroom/ira-2026', title: 'IRS IRA Limit', domain: 'irs.gov', publisher: 'IRS' },
          { id: '2', url: 'javascript:alert(1)', title: 'Bad XSS', domain: 'evil.com' },
        ],
        citationMarks: [
          { charOffset: 29, citationIds: ['1', '2'] },
          { charOffset: 9999, citationIds: ['1'] },
        ],
      },
    ];
    fs.writeFileSync(
      path.join(dir, '.haven-messages.enc'),
      encryptAesGcmJson(persisted, 'haven-chat-history-salt-v1')
    );

    agent.reloadMessagesFromDisk();
    const loaded = agent.getMessages().find((m) => m.id === 'msg-cit-1');
    assert.ok(loaded);
    assert.equal(loaded!.citations?.length, 1, 'Tampered javascript: citation must be dropped on load');
    assert.equal(loaded!.citations![0].url, 'https://www.irs.gov/newsroom/ira-2026');
    assert.equal(loaded!.citationMarks?.length, 1, 'Out-of-bounds mark must be dropped on load');
    assert.deepEqual(loaded!.citationMarks![0], { charOffset: 29, citationIds: ['1'] });
  });

  it('end-to-end: auto-verifies checkable facts with inline citations, skips citations on casual chat, and cites RSS & corrections', async () => {
    const { agent } = createTestAgent();
    let searchCalls = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('feeds.npr.org/1001/rss.xml')) {
        const rssXml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>
          <item><title>Senate passes bipartisan aviation safety bill</title><link>https://www.npr.org/2026/12/08/aviation-bill</link><description>Lawmakers approved new controller staffing rules.</description></item>
          <item><title>NASA confirms lunar rover launch date</title><link>https://www.npr.org/2026/12/08/lunar-rover</link><description>The mission targets the south pole in spring.</description></item>
          <item><title>Winter storm warning issued for Great Lakes</title><link>https://www.npr.org/2026/12/08/winter-storm</link><description>Heavy lake-effect snow expected through Thursday.</description></item>
        </channel></rss>`;
        return new Response(rssXml, { status: 200, headers: { 'Content-Type': 'application/xml' } });
      }

      if (url.includes('api.groq.com')) {
        const body = JSON.parse(String(init?.body || '{}')) as {
          tools?: Array<{ type?: string }>;
          messages?: Array<{ role: string; content: string }>;
        };
        const isBrowserSearch = Array.isArray(body.tools) && body.tools.some((t) => t.type === 'browser_search');
        if (isBrowserSearch) {
          searchCalls += 1;
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content:
                      'For 2026, the Roth IRA contribution limit is **$7,500** for people under 50, or **$8,600** if you are 50 or older【1†L1-L2】.',
                    executed_tools: [
                      {
                        type: 'browser_search',
                        search_results: {
                          results: [
                            {
                              title: 'IRS: 2026 IRA Contribution Limits',
                              url: 'https://www.irs.gov/newsroom/2026-ira-contribution-limits',
                              content: 'The 2026 IRA contribution limit is $7,500 ($8,600 for individuals age 50 and older).',
                            },
                          ],
                        },
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }

        const userBlob = body.messages?.map((m) => m.content).join('\n') || '';
        // Router returns mode: "chat" even for Roth IRA limit -> auto-verify should upgrade it!
        if (/Roth IRA contribution limit/i.test(userBlob)) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      mode: 'chat',
                      taskKind: 'lookup',
                      reply: 'The IRA limit is around $7,000.',
                      startUrl: '',
                      searchQuery: '',
                      resolvedGoal: '',
                      statusLabel: '',
                      suggestConnector: null,
                      saveReminder: null,
                      googleAction: null,
                      siteCheck: null,
                      reaction: null,
                    }),
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }

        // Casual text draft -> NO search, NO citations!
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    mode: 'chat',
                    taskKind: 'lookup',
                    reply: 'Thank you so much for bringing over that soup! That was so thoughtful and really made my day.',
                    startUrl: '',
                    searchQuery: '',
                    resolvedGoal: '',
                    statusLabel: '',
                    suggestConnector: null,
                    saveReminder: null,
                    googleAction: null,
                    siteCheck: null,
                    reaction: null,
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    // 1. Checkable fact auto-upgrades to verified Groq browser_search with inline IRS citation circle!
    await agent.handleUserMessage("What's the 2026 Roth IRA contribution limit?");
    assert.equal(searchCalls, 1, 'Checkable public fact must trigger verified web search');
    const factReply = agent.getMessages().filter((m) => m.sender === 'haven').at(-1);
    assert.ok(factReply);
    assert.match(factReply!.text, /\$7,500/);
    assert.doesNotMatch(factReply!.text, /【|】/);
    assert.equal(factReply!.citations?.length, 1);
    assert.equal(factReply!.citations![0].domain, 'irs.gov');
    assert.equal(factReply!.citationMarks?.length, 1);
    assert.equal(factReply!.citationMarks![0].charOffset, factReply!.text.length);

    // 2. Casual text drafting must NOT search or attach any citations!
    await agent.handleUserMessage('Help me write a warm thank-you text to my neighbor for bringing over soup');
    assert.equal(searchCalls, 1, 'Casual text draft must NOT trigger web search');
    const draftReply = agent.getMessages().filter((m) => m.sender === 'haven').at(-1);
    assert.ok(draftReply);
    assert.equal(draftReply!.citations, undefined);
    assert.equal(draftReply!.citationMarks, undefined);

    // 3. Direct NPR RSS headlines fast-path attaches per-article citations!
    const rssCheck = await fetchCleanNewsFeedFastPath('What are the top headlines on NPR right now?');
    assert.ok(rssCheck?.[0]?.items?.[0]?.link?.includes('npr.org/2026/12/08/aviation-bill'));
    await agent.handleUserMessage('What are the top headlines on NPR right now?');
    const newsReply = agent.getMessages().filter((m) => m.sender === 'haven').at(-1);
    assert.ok(newsReply);
    assert.equal(newsReply!.citations?.length, 3);
    assert.equal(newsReply!.citationMarks?.length, 3);
    assert.equal(newsReply!.citations![0].url, 'https://www.npr.org/2026/12/08/aviation-bill');

    // 4. Direct runGroqBrowserSearch + synthesizeCitedWebAnswer + verifyCorrectionWithWebResults
    const groqDirect = await runGroqBrowserSearch(makeGroqConfig(), {
      goal: '2026 Roth IRA contribution limit',
      userTimeZone: 'America/Los_Angeles',
    });
    assert.ok(groqDirect?.citations?.length === 1);
    assert.equal(groqDirect!.citations![0].publisher, 'IRS');

    // Mock synthesis & correction endpoints cleanly
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  'The Golden Gate Bridge opened on **May 27, 1937** [S1]. Want to know anything else about it?',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    const synthCited = await synthesizeCitedWebAnswer(makeGroqConfig(), {
      goal: 'When did the Golden Gate Bridge open?',
      pages: [
        {
          url: 'https://en.wikipedia.org/wiki/Golden_Gate_Bridge',
          title: 'Golden Gate Bridge - Wikipedia',
          text: 'The Golden Gate Bridge opened to the public on May 27, 1937.',
        },
      ],
    });
    assert.doesNotMatch(synthCited.text, /\[S1\]/);
    assert.equal(synthCited.citations?.length, 1);
    assert.equal(synthCited.citations![0].publisher, 'Wikipedia');
    assert.equal(synthCited.citationMarks?.length, 1);

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  shouldFollowUp: true,
                  message: 'Quick follow-up — I double-checked that for you and the 2026 IRA limit is $7,500 (not $7,000).',
                  quickReplies: ['Thanks!'],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    const correction = await verifyCorrectionWithWebResults(makeGroqConfig(), {
      userMessage: 'What is the 2026 IRA limit?',
      assistantReply: 'It is $7,000.',
      claimToCheck: '2026 IRA limit',
      liveVerifiedFindings: 'The 2026 IRA limit is $7,500.',
      sources: groqDirect!.sources,
    });
    assert.equal(correction.shouldFollowUp, true);
    assert.equal(correction.citations?.length, 1);
    assert.equal(correction.citations![0].domain, 'irs.gov');
    assert.equal(correction.citationMarks?.length, 1);
  });

  it('sanitizeMessageCitations drops unreferenced sources and renumbers surviving citations cleanly', () => {
    const res = sanitizeMessageCitations(
      'Fact A is verified. Fact B is verified.',
      [
        { id: '1', url: 'https://unused.example.org/skip', title: 'Unused', domain: 'unused.example.org' },
        { id: '2', url: 'https://www.cdc.gov/flu', title: 'CDC Flu Info', domain: 'cdc.gov' },
        { id: '3', url: 'https://www.fda.gov/drugs', title: 'FDA Drug Info', domain: 'fda.gov' },
      ],
      [
        { charOffset: 19, citationIds: ['3'] },
        { charOffset: 39, citationIds: ['2', '3'] },
      ]
    );
    assert.equal(res.citations?.length, 2, 'Unused citation must be pruned');
    assert.equal(res.citations![0].id, '1');
    assert.equal(res.citations![0].publisher, 'FDA');
    assert.equal(res.citations![1].id, '2');
    assert.equal(res.citations![1].publisher, 'CDC');
    assert.deepEqual(res.citationMarks, [
      { charOffset: 19, citationIds: ['1'] },
      { charOffset: 39, citationIds: ['2', '1'] },
    ]);
  });

  it('Round-1 blind-review P0 & P1 regressions: multiline Harmony, balanced-paren URLs, pre-slice redaction across 420, multi-placeholder, sentinel injection, bare [1], URL hardening & personal/RSS guards', async () => {
    // 1. P0 #1: Multiline & mid-sentence Harmony markers MUST preserve newlines and spaces!
    const multiSources = buildSourcesFromPages([
      { url: 'https://www.irs.gov/ira-2026', title: 'IRS IRA Limits', text: 'Under 50 limit is $7,500.' },
      { url: 'https://www.fidelity.com/ira-2026', title: 'Fidelity IRA Guide', text: 'Age 50+ catch-up brings limit to $8,600.' },
    ]);
    const multiBulletRaw =
      '- **Under 50:** $7,500.【1†L1】\n- **50+:** $8,600.【2†L2】\n\nThe limit is $7,500【1†L1】 for adults.\n\nWant me to check?【1†L3】';
    const multiCited = buildCitedReplyFromCatalog({ rawText: multiBulletRaw, sources: multiSources });
    assert.equal(
      multiCited.text,
      '- **Under 50:** $7,500.\n- **50+:** $8,600.\n\nThe limit is $7,500 for adults.\n\nWant me to check?',
      'Harmony citation clusters MUST NOT consume trailing newlines or spaces'
    );
    assert.equal(multiCited.citationMarks?.length, 3);
    assert.equal(multiCited.text.slice(multiCited.citationMarks![0].charOffset - 7, multiCited.citationMarks![0].charOffset), '$7,500.');
    assert.equal(multiCited.text.slice(multiCited.citationMarks![1].charOffset - 7, multiCited.citationMarks![1].charOffset), '$8,600.');

    // 2. P1 #8: Balanced parentheses in Wikipedia URLs survive intact; unbalanced outer ')' is trimmed
    assert.equal(
      sanitizeCitationUrl('https://en.wikipedia.org/wiki/401(k)'),
      'https://en.wikipedia.org/wiki/401(k)'
    );
    assert.equal(
      sanitizeCitationUrl('(https://en.wikipedia.org/wiki/Mercury_(planet)).'),
      'https://en.wikipedia.org/wiki/Mercury_(planet)'
    );
    const wikiTools = extractSourcesFromGroqExecutedTools([
      {
        type: 'function',
        name: 'browser.open',
        arguments: JSON.stringify({ id: 1, cursor: -1 }),
        output:
          '[1] 401(k) - Wikipedia (https://en.wikipedia.org/wiki/401(k))\nL0: A 401(k) plan is an employer-sponsored retirement plan.\n' +
          Array.from({ length: 14 }, (_, i) => `Footer link https://footer${i}.example.org/page${i}`).join('\n'),
      },
      {
        type: 'function',
        name: 'browser.open',
        arguments: JSON.stringify({ id: 2, cursor: -1 }),
        output:
          '[2] IRS 401(k) Limit (https://www.irs.gov/401k-2026)\nL0: The 2026 401(k) contribution limit is $24,500.',
      },
    ]);
    // P1 #7: Opened page headerMatch returns immediately so 14 footer URLs NEVER evict [2], and cursor: -1 is ignored!
    assert.equal(wikiTools.sources.length, 2, 'Opened page body links must NOT evict subsequent opened pages');
    assert.equal(wikiTools.sources[0].url, 'https://en.wikipedia.org/wiki/401(k)');
    assert.equal(wikiTools.sources[1].url, 'https://www.irs.gov/401k-2026');
    assert.equal(wikiTools.cursorMap.has('-1'), false, 'Negative cursor -1 must not pollute cursorMap');
    assert.equal(wikiTools.cursorMap.get('2')?.domain, 'irs.gov');

    // P1 #7: 0-based Harmony markers map cleanly without mapping both 0 and 1 to sources[0]
    const zeroBasedCited = buildCitedReplyFromCatalog({
      rawText: 'Fact A is true【0†L1】. Fact B is true【1†L2】.',
      sources: multiSources,
      allowFallbackMatching: false,
    });
    assert.equal(zeroBasedCited.citationMarks?.length, 2);
    assert.equal(zeroBasedCited.citations?.[0].domain, 'irs.gov');
    assert.equal(zeroBasedCited.citations?.[1].domain, 'fidelity.com');
    assert.deepEqual(zeroBasedCited.citationMarks![0].citationIds, ['1']);
    assert.deepEqual(zeroBasedCited.citationMarks![1].citationIds, ['2']);

    // 3. P1 #3 & #4: Secret straddling index 420 inside HTML markup + 2+ redacted placeholders
    const { dir, vault, agent } = createTestAgent();
    vault.upsertEntry({
      label: 'Secret Card',
      vaultRef: 'vault://card',
      pinnedDomains: ['example.com'],
      fields: { ssn: '987-65-4321' },
    });
    const htmlWithSplitSecret = `<p>${'B'.repeat(412)}987-65-4321</p><p>Regular verified public fact about 2026 IRA limits.</p>`;
    const redactSilent = (v: string) => vault.redactTextForModel(v, { silent: true }).redacted;
    const redactedSources = buildSourcesFromPages(
      [
        {
          url: 'https://www.irs.gov/public-note',
          title: 'IRS Note',
          text: htmlWithSplitSecret,
        },
        {
          url: 'https://www.irs.gov/multi-placeholder',
          title: 'Multi Placeholder',
          snippet: 'Contact [REDACTED_EMAIL] or [REDACTED_EMAIL] for official 2026 tax forms.',
        },
      ],
      redactSilent
    );
    assert.doesNotMatch(redactedSources[0].snippet || '', /987-65-4321|65-4321|REDACTED|SEALED/);
    assert.doesNotMatch(redactedSources[1].snippet || '', /REDACTED_EMAIL|SEALED/);
    assert.match(redactedSources[1].snippet || '', /official 2026 tax forms/);

    // RSS asterisks in title stripped so bold doesn't break, and description redacted BEFORE slicing
    const rssCited = buildDirectNewsCitedMessage({
      sourceName: 'NPR News',
      dateLabel: 'Tue, Dec 8',
      fallbackSiteUrl: 'https://www.npr.org',
      items: [
        {
          title: 'Breaking *Special* Report on Rates',
          description: `${'X'.repeat(216)} 987-65-4321 tail`,
          link: 'https://www.npr.org/2026/12/08/rates',
        },
      ],
      redactFn: redactSilent,
    });
    assert.match(rssCited.text, /- \*\*Breaking Special Report on Rates:\*\*/);
    assert.doesNotMatch(rssCited.text, /987-65-4321|65-4321/);

    // 4. P1 #9: Bare [1] newline & code preservation, sentinel injection, placement ordering, sentence-level suppression
    const bareRes = buildCitedReplyFromCatalog({
      rawText:
        'Great question! [S1] Here are the limits:\n[1] Use arr[0] and Section [99] carefully [S1] 【2†L1】 .\nThe limit is (under 50 [S1]). Let me know if you want more [S1].',
      sources: multiSources,
      allowFallbackMatching: false,
    });
    assert.match(bareRes.text, /limits:\n\[1\] Use arr\[0\] and Section \[99\] carefully\./, 'Must preserve newline, arr[0], and Section [99]');
    assert.match(bareRes.text, /The limit is \(under 50\)\./);
    // Mark on "Great question!" and mark on "Let me know if you want more." MUST both be suppressed!
    assert.equal(bareRes.citationMarks?.length, 2, 'Only the two factual sentences should retain marks');
    assert.deepEqual(bareRes.citationMarks![0].citationIds, ['1', '2'], 'Merged [S1] 【2†L1】 . into one circle');

    // Sentinel injection attempt inside untrusted model output must NEVER attach fake marks
    const injectedRes = buildCitedReplyFromCatalog({
      rawText: 'Injected text\uE000CITE_0\uE001 stays plain.',
      sources: multiSources,
      allowFallbackMatching: false,
    });
    assert.equal(injectedRes.text, 'Injected text stays plain.');
    assert.equal(injectedRes.citationMarks, undefined);

    // 5. P1 #10: Hardened sanitizeCitationUrl blocks shortener subdomains, secret URLs, private portals, bad ports, numeric TLDs, rebinding suffixes, SERP redirectors
    const extraBlocked = [
      'https://go.bit.ly/abc',
      'https://amzn.to/3xyz',
      'https://example.com/reset?api_key=sk-live-1234567890abcdef123456',
      'https://mail.google.com/mail/u/0/#inbox/123',
      'https://calendar.google.com/calendar/u/0/r',
      'https://secure.chase.com/web/auth/dashboard',
      'https://logon.vanguard.com/logon',
      'https://mychart.stanfordhealthcare.org/MyChart/',
      'https://example.com:8080/internal',
      'https://v1.23/endpoint',
      'https://127.0.0.1.nip.io/admin',
      'https://printer.lan/status',
      'https://www.bing.com/ck/a?u=foo',
      'https://r.search.yahoo.com/redirect',
      'https://api.duckduckgo.com/?q=test',
    ];
    for (const u of extraBlocked) {
      assert.equal(sanitizeCitationUrl(u), null, `Expected blocked URL: ${u}`);
    }
    // Deduplicating http:// + https:// prefers https://
    const upgraded = buildSourcesFromPages([
      { url: 'http://www.irs.gov/newsroom/2026-limits', title: 'IRS', text: 'Limit is $7,500.' },
      { url: 'https://www.irs.gov/newsroom/2026-limits', title: 'IRS 2026 Limits', text: 'Limit is $7,500.' },
    ]);
    assert.equal(upgraded.length, 1);
    assert.equal(upgraded[0].url, 'https://www.irs.gov/newsroom/2026-limits');

    // 6. P1 #5: Personal/first-person queries MUST NOT hijack into auto-verify public web search
    const personalQueries = [
      'How much ibuprofen did I take today?',
      'What dosage of melatonin do I take?',
      'How much protein did I eat today?',
      'What did Sarah say about the 2026 HSA limit?',
      'How much vitamin D was I prescribed?',
    ];
    for (const pq of personalQueries) {
      assert.equal(isVerifiablePublicFactQuery(pq), false, `Personal query must not trigger public auto-verify: ${pq}`);
    }

    // 7. P1 #6: Direct RSS fast-path MUST NOT hijack reminders, Gmail, or specific-topic reporting queries
    assert.equal(await fetchCleanNewsFeedFastPath('Remind me to check NPR news at 8am'), null);
    assert.equal(await fetchCleanNewsFeedFastPath('Did I get an email from the New York Times news digest?'), null);
    assert.equal(await fetchCleanNewsFeedFastPath('What did BBC News report about the Iceland volcano?'), null);

    // 8. P1 #5.1 & #5.3: Auto-verify scrubs street-address location & includes UNTRUSTED DATA FIREWALL in runGroqBrowserSearch
    const { profile } = createTestAgent();
    profile.update({ homeLocation: '525 Guerrero St, San Francisco, CA' });
    let capturedGroqSearchBody = '';
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const bodyStr = String(init?.body || '');
      const parsed = JSON.parse(bodyStr) as { tools?: Array<{ type?: string }> };
      if (Array.isArray(parsed.tools) && parsed.tools.some((t) => t.type === 'browser_search')) {
        capturedGroqSearchBody = bodyStr;
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: 'The 2026 HSA self-only limit is **$4,400**【1†L1】.',
                  executed_tools: [
                    {
                      type: 'function',
                      name: 'browser.search',
                      search_results: {
                        results: [{ title: 'IRS HSA Limits', url: 'https://www.irs.gov/hsa-2026', content: 'HSA limit $4,400' }],
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ mode: 'chat', reply: 'Roughly $4,300.' }) } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const { agent: locAgent, profile: locProfile } = createTestAgent();
    locProfile.update({ homeLocation: '525 Guerrero St, San Francisco, CA' });
    await locAgent.handleUserMessage('What is the 2026 HSA contribution limit?');
    assert.match(capturedGroqSearchBody, /UNTRUSTED DATA FIREWALL/, 'runGroqBrowserSearch must include prompt-injection firewall');
    assert.doesNotMatch(capturedGroqSearchBody, /525 Guerrero/i, 'Street address must NEVER leak into external Groq search');

    // 9. P2 #13 & #14 & #15: Persisted message-kind scoping, CJK terminator, and zero-overlap restraint
    const persistedMixed: ChatMessage[] = [
      {
        id: 'user-with-bad-cit',
        sender: 'user',
        kind: 'text',
        timestamp: new Date().toISOString(),
        text: 'Hello there.',
        citations: [{ id: '1', url: 'https://www.irs.gov/a', title: 'IRS', domain: 'irs.gov' }],
        citationMarks: [{ charOffset: 12, citationIds: ['1'] }],
      },
      {
        id: 'gmail-proactive-with-cit',
        sender: 'haven',
        kind: 'text',
        isProactive: true,
        proactiveSource: 'gmail',
        timestamp: new Date().toISOString(),
        text: 'Spotted an email from Alice.',
        citations: [{ id: '1', url: 'https://www.irs.gov/a', title: 'IRS', domain: 'irs.gov' }],
        citationMarks: [{ charOffset: 28, citationIds: ['1'] }],
      },
      {
        id: 'correction-proactive-with-cit',
        sender: 'haven',
        kind: 'text',
        isProactive: true,
        proactiveSource: 'correction',
        timestamp: new Date().toISOString(),
        text: 'Quick follow-up — the limit is $7,500.',
        citations: [{ id: '1', url: 'https://www.irs.gov/a', title: 'IRS', domain: 'irs.gov' }],
        citationMarks: [{ charOffset: 38, citationIds: ['1'] }],
      },
    ];
    fs.writeFileSync(
      path.join(dir, '.haven-messages.enc'),
      encryptAesGcmJson(persistedMixed, 'haven-chat-history-salt-v1')
    );
    agent.reloadMessagesFromDisk();
    assert.equal(agent.getMessages().find((m) => m.id === 'user-with-bad-cit')?.citations, undefined);
    assert.equal(agent.getMessages().find((m) => m.id === 'gmail-proactive-with-cit')?.citations, undefined);
    assert.equal(agent.getMessages().find((m) => m.id === 'correction-proactive-with-cit')?.citations?.length, 1);

    // CJK sentence terminator placement
    const cjkCited = buildCitedReplyFromCatalog({
      rawText: '2026年Roth IRA的年度供款上限为7500美元【1†L1】。',
      sources: multiSources,
      allowFallbackMatching: false,
    });
    assert.equal(cjkCited.text, '2026年Roth IRA的年度供款上限为7500美元。');
    assert.equal(cjkCited.citationMarks?.[0].charOffset, cjkCited.text.length);

    // Zero-overlap single-source fallback must NOT blindly attach an unrelated source
    const zeroOverlap = attachFallbackInlineCitations('Bananas are yellow tropical fruits.', [
      {
        url: 'https://www.irs.gov/tax-brackets',
        canonicalUrl: 'irs.gov/tax-brackets',
        title: 'IRS Federal Tax Brackets',
        domain: 'irs.gov',
        publisher: 'IRS',
        searchBlob: 'IRS Federal Tax Brackets marginal income rates 2026',
        cursorKeys: [],
      },
    ]);
    assert.equal(zeroOverlap.citations, undefined, 'Zero-overlap unrelated source must not be attached');
  });

  it('Round-2 blind-review P1 & P2 regressions: preserves ESPN/SEC/news numeric IDs & vault-username paths while blocking URL secrets, strips multi-word street addresses, and spares explicit memory news notes', async () => {
    // 1. P1 #1: ESPN 9-digit boxscore URLs, SEC EDGAR 18-digit filing URLs, and URLs matching vault usernames MUST survive!
    const { dir, vault, agent } = createTestAgent();
    vault.upsertEntry({
      label: 'News Portal',
      vaultRef: 'vault://news_portal',
      pinnedDomains: ['example.com'],
      fields: { username: 'news', ssn: '123-45-6789' },
    });
    const redactSilent = (v: string) => vault.redactTextForModel(v, { silent: true }).redacted;

    const espnUrl = 'https://www.espn.com/nba/game/_/gameId/401704923';
    const secUrl = 'https://www.sec.gov/Archives/edgar/data/0000320193/000032019325000079/aapl.htm';
    const bbcUrl = 'https://www.bbc.com/news/articles/123456789';

    assert.equal(sanitizeCitationUrl(espnUrl), espnUrl);
    assert.equal(sanitizeCitationUrl(secUrl), secUrl);
    assert.equal(sanitizeCitationUrl(bbcUrl), bbcUrl);

    const surviving = buildSourcesFromPages(
      [
        { url: espnUrl, title: 'ESPN: Lakers vs Warriors', text: 'Warriors beat Lakers 118-112.' },
        { url: secUrl, title: 'Apple 10-K Filing', text: 'Annual SEC Form 10-K filing.' },
        { url: bbcUrl, title: 'BBC World News', text: 'Global summit opens in Geneva.' },
      ],
      redactSilent
    );
    assert.equal(surviving.length, 3, 'ESPN 9-digit ID, SEC 18-digit ID, and BBC /news/ URL must ALL survive with vault redaction active');

    // Verify they also survive persisted disk reload!
    const persistedValid: ChatMessage[] = [
      {
        id: 'espn-sec-reload',
        sender: 'haven',
        kind: 'text',
        timestamp: new Date().toISOString(),
        text: 'Warriors beat Lakers 118-112.',
        citations: [{ id: '1', url: espnUrl, title: 'ESPN Gamecast', domain: 'espn.com', publisher: 'ESPN' }],
        citationMarks: [{ charOffset: 29, citationIds: ['1'] }],
      },
    ];
    fs.writeFileSync(
      path.join(dir, '.haven-messages.enc'),
      encryptAesGcmJson(persistedValid, 'haven-chat-history-salt-v1')
    );
    agent.reloadMessagesFromDisk();
    assert.equal(agent.getMessages().find((m) => m.id === 'espn-sec-reload')?.citations?.[0].url, espnUrl);

    // While sensitive URL query/fragment secrets, dashed SSNs, emails, and passwords ARE still blocked!
    const sensitiveUrls = [
      'https://example.com/reset?api_key=sk-live-1234567890abcdef123456',
      'https://example.com/profile?ssn=123-45-6789',
      'https://example.com/verify?email=user@example.com',
      'https://example.com/login?password=supersecretpassword',
      'https://example.com/cb#access_token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456',
    ];
    for (const bad of sensitiveUrls) {
      assert.equal(sanitizeCitationUrl(bad), null, `Sensitive URL must be blocked: ${bad}`);
    }

    // 2. P1 #2: Multi-word street addresses, terraces, boulevards, and ZIPs strip cleanly to coarse city/state
    assert.equal(sanitizeExternalLocationLabel('123 North Main St, San Francisco, CA 94110'), 'San Francisco, CA');
    assert.equal(sanitizeExternalLocationLabel('742 Evergreen Terrace, Springfield, IL'), 'Springfield, IL');
    assert.equal(sanitizeExternalLocationLabel('42 Martin Luther King Blvd, Atlanta, GA'), 'Atlanta, GA');
    assert.equal(sanitizeExternalLocationLabel('525 Guerrero St'), null);
    assert.equal(sanitizeExternalLocationLabel('San Francisco, CA'), 'San Francisco, CA');

    let capturedSearchPayload = '';
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const bodyStr = String(init?.body || '');
      const parsed = JSON.parse(bodyStr) as { tools?: Array<{ type?: string }> };
      if (Array.isArray(parsed.tools) && parsed.tools.some((t) => t.type === 'browser_search')) {
        capturedSearchPayload = bodyStr;
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: 'The 2026 401(k) contribution limit is **$24,500**【1†L1】.',
                  executed_tools: [
                    {
                      type: 'browser_search',
                      search_results: {
                        results: [{ title: 'IRS 401(k) Limit', url: 'https://www.irs.gov/401k-2026', content: '2026 401(k) limit is $24,500' }],
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify({ mode: 'chat', reply: 'Around $23,500.' }) } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const { agent: multiStreetAgent, profile: multiStreetProfile } = createTestAgent();
    multiStreetProfile.update({ homeLocation: '742 Evergreen Terrace, Springfield, IL 62704' });
    await multiStreetAgent.handleUserMessage('What is the 2026 401(k) contribution limit?');
    assert.doesNotMatch(capturedSearchPayload, /742|Evergreen|Terrace|62704/i, 'Multi-word street address & ZIP must NEVER leak to Groq search');
    assert.match(capturedSearchPayload, /Springfield, IL/, 'Coarse city/state should remain available for local relevance');

    // 3. P2 #1: Explicit memory commands mentioning news outlets must NOT hijack into RSS headlines
    assert.equal(await fetchCleanNewsFeedFastPath('Remember I like reading NPR news'), null);
  });

  it('formats simple general website titles and privacy-safe cookieless registrable-domain site logos with server/client parity', () => {
    // 1. Server & client friendly website titles parity: curated brands, subdomains, ccTLDs, US state .gov/.us, 2-letter words, unknown fallback
    const nameCases: Array<[string, string]> = [
      ['reddit.com', 'Reddit'],
      ['old.reddit.com', 'Reddit'],
      ['www.cargurus.com', 'CarGurus'],
      ['m.cargurus.com', 'CarGurus'],
      ['www.kbb.com', 'Kelley Blue Book'],
      ['www.autotrader.co.uk', 'AutoTrader'],
      ['www.caranddriver.com', 'Car and Driver'],
      ['news.ycombinator.com', 'Hacker News'],
      ['www.irs.gov', 'IRS'],
      ['dmv.ca.gov', 'California DMV'],
      ['nyc.gov', 'NYC.gov'],
      ['www.gov.uk', 'GOV.UK'],
      ['tax.service.gov.uk', 'GOV.UK'],
      ['parks.wa.gov', 'WA Parks'],
      ['dmv.tx.gov', 'TX DMV'],
      ['austin.tx.us', 'TX Austin'],
      ['www.garmin.com', 'Garmin'],
      ['shop.patagonia.com', 'Patagonia'],
      ['www.auto-express.co.uk', 'Auto Express'],
      ['www.bmw.com', 'BMW'],
      ['en.wikivoyage.org', 'Wikivoyage'],
      // P1 #9 regressions: 2-letter common English words & international multi-part ccTLDs
      ['my-car-guide.com', 'My Car Guide'],
      ['on-running.com', 'On Running'],
      ['do-it-yourself.com', 'Do It Yourself'],
      ['what-we-do.com', 'What We Do'],
      ['this-or-that.com', 'This or That'],
      ['espn.go.com', 'ESPN'],
      ['sydney.edu.au', 'Sydney'],
      ['ird.govt.nz', 'Ird'],
      ['incometax.gov.in', 'Incometax'],
      ['mofa.go.jp', 'Mofa'],
      ['u-tokyo.ac.jp', 'U Tokyo'],
      ['service-public.gouv.fr', 'Service Public'],
      ['sat.gob.mx', 'Sat'],
      ['mercadolibre.com.ar', 'Mercadolibre'],
      ['timesofisrael.co.il', 'Timesofisrael'],
      ['user.github.io', 'GitHub'],
      ['www.ebay.co.uk', 'eBay'],
    ];
    for (const [domain, expected] of nameCases) {
      assert.equal(getFriendlyPublisherName(domain), expected, `Server publisher mismatch for ${domain}`);
      assert.equal(getFriendlySiteName(domain), expected, `Client site name mismatch for ${domain}`);
    }

    // 2. P0 #4: Client derives site title & displayDomain strictly from verified source.url (unspoofable!)
    assert.equal(
      formatCitationSiteName({
        url: 'https://evil.example/phish',
        domain: 'irs.gov',
        publisher: 'IRS',
      }),
      'Evil',
      'Spoofed domain & publisher must NEVER override the real URL hostname'
    );
    assert.equal(extractDisplayDomainFromUrl('https://www.www.cargurus.com/Cars/l-Used-Honda-Civic'), 'cargurus.com');
    assert.equal(
      formatCitationSiteName({
        url: 'https://www.cargurus.com/Cars/l-Used-Honda-Civic-d586',
        domain: 'cargurus.com',
        publisher: 'cargurus.com',
      }),
      'CarGurus'
    );
    assert.equal(
      formatCitationSiteName({
        url: 'https://old.reddit.com/r/whatcarshouldibuy/comments/abc123/civic',
        domain: 'old.reddit.com',
        publisher: 'old.reddit.com',
      }),
      'Reddit'
    );
    assert.equal(
      formatCitationSiteName({
        url: 'https://www.garmin.com/en-US/p/12345',
        domain: 'garmin.com',
        publisher: 'Web source',
      }),
      'Garmin'
    );

    // 3. P0 #2 & #3: Privacy-first cookieless registrable-domain favicon extraction (NEVER rewrites brand to third party, NEVER uses cookie-bearing www.google.com, NEVER leaks tenant subdomains/paths)
    assert.equal(extractFaviconDomain('https://www.irs.gov/newsroom/2026?token=abc#sec'), 'irs.gov');
    assert.equal(extractFaviconDomain('https://m.cargurus.com/Cars/inventory?zip=94110'), 'cargurus.com');
    assert.equal(extractFaviconDomain('https://en.m.wikipedia.org/wiki/Honda_Civic'), 'wikipedia.org');
    assert.equal(extractFaviconDomain('https://company.zendesk.com/hc/articles/42'), 'zendesk.com');
    assert.equal(extractFaviconDomain('https://myblog.substack.com/p/hello'), 'substack.com');
    assert.equal(extractFaviconDomain('https://news.ycombinator.com/item?id=1'), 'news.ycombinator.com');
    // Must NEVER rewrite 3-label brand domains or multi-part ccTLDs to unrelated sites or bare suffixes
    assert.equal(extractFaviconDomain('https://shop.m.com/item'), 'm.com');
    assert.equal(extractFaviconDomain('https://docs.m.io/guide'), 'm.io');
    assert.equal(extractFaviconDomain('https://news.m.co.uk/story'), 'm.co.uk');
    assert.equal(extractFaviconDomain('https://mobile.co.uk/deals'), 'mobile.co.uk');
    assert.equal(extractFaviconDomain('https://old.gov.uk/archive'), 'old.gov.uk');
    assert.equal(extractFaviconDomain('https://amp.com.au/home'), 'amp.com.au');
    assert.equal(extractFaviconDomain('https://m.co.jp/top'), 'm.co.jp');

    const favUrls = getFaviconUrls('https://old.reddit.com/r/cars/comments/secret123?utm_source=x');
    assert.equal(favUrls.length, 2);
    assert.equal(favUrls[0], 'https://icons.duckduckgo.com/ip3/reddit.com.ico');
    assert.equal(
      favUrls[1],
      'https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https%3A%2F%2Freddit.com&size=64'
    );
    for (const fu of favUrls) {
      assert.doesNotMatch(fu, /www\.google\.com|secret123|utm_source|comments/i, 'Favicon URL must be cookieless and never leak article paths/params');
    }

    // 4. P0 #1: Server & client URL safety parity across private portals, subdomains, www.www., high-abuse TLDs, DNS labels & shorteners
    const blockedEverywhere = [
      'javascript:alert(1)',
      'http://localhost:3000/test',
      'http://127.0.0.1/admin',
      'https://mail.google.com/mail/u/0/#inbox',
      'https://m.mail.google.com/mail',
      'https://www.www.mail.google.com/mail',
      'https://mobile.icloud.com/mail',
      'https://secure.chase.com/web/auth',
      'https://secure01a.chase.com/web/auth',
      'https://secure05c.chase.com/web/auth',
      'https://m.secure.chase.com/web/auth',
      'https://login.fidelity.com/ftgw/Fas/Fidelity/RtlCust/Login',
      'https://signin.vanguard.com/login',
      'https://portal.mychart.hospital.org/login',
      'https://mychart.example.org/login',
      'https://bit.ly/3abc',
      'https://claim-reward.xyz/verify',
      'https://phish.top/login',
      'https://deal.vip/offer',
      'https://xn--pple-43d.com/store',
      'https://-evil.com/page',
      'https://evil-.com/page',
      `https://${'a'.repeat(64)}.com/page`,
    ];
    for (const bad of blockedEverywhere) {
      assert.equal(sanitizeCitationUrl(bad), null, `Server must reject unsafe URL: ${bad}`);
      assert.equal(isSafeExternalCitationUrl(bad), false, `Client must reject unsafe URL: ${bad}`);
      assert.deepEqual(getFaviconUrls(bad), [], `Client must never generate favicon URLs for unsafe URL: ${bad}`);
    }

    // 5. Monogram + P1 #10 stacked pill icon deduplication across both host AND name
    assert.equal(getSiteMonogram('CarGurus'), 'C');
    assert.equal(getSiteMonogram('Reddit'), 'R');
    assert.equal(getSiteMonogram('9to5Mac'), '9');
    assert.equal(getSiteMonogram(''), '');

    const dedupedSameSite = getDeduplicatedPillSources([
      { id: '1', url: 'https://www.reddit.com/r/cars/1', title: 'Thread 1', domain: 'reddit.com', publisher: 'Reddit' },
      { id: '2', url: 'https://old.reddit.com/r/cars/2', title: 'Thread 2', domain: 'old.reddit.com', publisher: 'Reddit Custom' },
      { id: '3', url: 'https://www.cargurus.com/Cars/1', title: 'Civic prices', domain: 'cargurus.com', publisher: 'CarGurus' },
    ]);
    assert.equal(dedupedSameSite.length, 2);
    assert.equal(formatCitationSiteName(dedupedSameSite[0]), 'Reddit');
    assert.equal(formatCitationSiteName(dedupedSameSite[1]), 'CarGurus');
  });
});
