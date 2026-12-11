export type OpenSourceProvider = 'local_ollama' | 'private_vpc';

export type AvatarStyle = 'doorway' | 'pebble' | 'sunbeam' | 'sprout' | 'owl' | 'cloud';

export interface UserLocation {
  lat: number;
  lon: number;
  label: string;
  updatedAt: string;
}

export interface UserProfile {
  userName: string;
  assistantName: string;
  avatarStyle: AvatarStyle;
  textSize: 'normal' | 'large';
  onboardingCompleted: boolean;
  timeZone?: string;
  homeLocation?: string;
  currentLocation?: UserLocation | null;
  proactiveEnabled?: boolean;
  morningBriefEnabled?: boolean;
  quietHoursStart?: number;
  quietHoursEnd?: number;
}

export type ConnectorId =
  | 'calendar'
  | 'gmail'
  | 'plaid'
  | 'reminders'
  | 'contacts'
  | 'drive'
  | 'pharmacy';

export interface ConnectorDefinition {
  id: ConnectorId;
  name: string;
  providerLabel: string;
  shortDesc: string;
  permissionSummary: string;
  accessLevel: string;
  connected: boolean;
  connectedAt: string | null;
  sourceLabel?: string;
  itemCount: number;
}

export interface ConnectorsSnapshot {
  connectors: ConnectorDefinition[];
  nudgedKeys: string[];
  mutedProactiveSenders?: string[];
}

export type VMStatus =
  | 'sleeping'
  | 'booting'
  | 'active'
  | 'waiting_approval'
  | 'takeover'
  | 'shredding';

export interface EngineConfigClient {
  provider: OpenSourceProvider;
  baseUrl: string;
  model: string;
  apiKey: string;
  hasApiKey?: boolean;
  availableModels?: string[];
  requireApprovalForPayments: boolean;
  redactPiiBeforeModel: boolean;
  strictDomainPinning: boolean;
  autoShredIdleSec: number;
}

export interface VaultEntryMeta {
  id: string;
  label: string;
  vaultRef: string;
  pinnedDomains: string[];
  fields: Record<string, string>;
  hasSavedSession?: boolean;
  updatedAt: string;
}

export interface PrivacyAuditEntry {
  id: string;
  timestamp: string;
  category:
    | 'vault_inject'
    | 'pii_redacted'
    | 'egress_allow'
    | 'egress_block'
    | 'vm_lifecycle'
    | 'approval_gate';
  summary: string;
  detail?: string;
  modelSaw?: string;
  vmExecuted?: string;
}

export type ActivityCategory = 'task' | 'approval' | 'alert' | 'memory';

export type ActivityIcon =
  | 'calendar'
  | 'email'
  | 'web'
  | 'bank'
  | 'reminder'
  | 'alert'
  | 'memory'
  | 'organize'
  | 'approval'
  | 'backup'
  | 'app';

export type ActivityStatus = 'done' | 'approved' | 'declined' | 'ignored' | 'snoozed' | 'auto';

export interface ActivityItem {
  id: string;
  timestamp: string;
  category: ActivityCategory;
  icon: ActivityIcon;
  title: string;
  detail?: string;
  status?: ActivityStatus;
  privacyTag?: string;
  messageId?: string;
  memoryId?: string;
  dedupeKey?: string;
}

export interface BrowserFrame {
  screenshotDataUrl: string;
  url: string;
  title: string;
  timestamp: string;
  viewport: { width: number; height: number };
  stepLabel?: string;
  redactedCount?: number;
}

export interface ApprovalRequest {
  id: string;
  title: string;
  description: string;
  merchantOrSite: string;
  amount?: string;
  details: Array<{ label: string; value: string }>;
  riskLevel: 'payment' | 'submission' | 'credential';
  status: 'pending' | 'approved' | 'rejected';
  screenshotDataUrl?: string;
}

export interface ConnectPromptCard {
  id: string;
  connectorId: ConnectorId;
  name: string;
  providerLabel: string;
  reason: string;
  permissionSummary: string;
  accessLevel: string;
  status: 'pending' | 'connected' | 'dismissed';
}

export interface ReceiptCard {
  title: string;
  confirmationCode: string;
  summary: string;
  items: Array<{ label: string; value: string }>;
  privacyStats: {
    secretsSharedWithAI: number;
    fieldsRedacted: number;
    vaultInjections: number;
    vmEphemeralId: string;
  };
}

export interface CredentialPromptCard {
  id: string;
  mode: 'save_and_login' | 'confirm_login';
  siteName: string;
  domain: string;
  loginUrl: string;
  actionSummary: string;
  savedUsernameMasked?: string;
  vaultRef?: string;
  hasSavedSession?: boolean;
  hasStoredPassword?: boolean;
  status: 'pending' | 'approved' | 'rejected';
}

export interface TwoFactorPromptCard {
  id: string;
  siteName: string;
  domain: string;
  promptText: string;
  mode?: 'code' | 'push_or_code';
  status: 'pending' | 'submitted' | 'cancelled';
}

export type ProactiveActionKind =
  | 'prompt'
  | 'ignore'
  | 'acknowledge'
  | 'complete_reminder'
  | 'snooze_reminder'
  | 'reopen_reminder'
  | 'complete_task'
  | 'snooze_task'
  | 'reopen_task'
  | 'mute_sender';

export interface ProactiveAction {
  id: string;
  label: string;
  kind: ProactiveActionKind;
  prompt?: string;
  style?: 'primary' | 'secondary' | 'muted';
  snoozeMinutes?: number;
}

export interface ProactiveMeta {
  triggerKey?: string;
  emailId?: string;
  senderEmail?: string;
  senderDomain?: string;
  senderName?: string;
  isAutomatedSender?: boolean;
  eventId?: string;
  eventTitle?: string;
  reminderId?: string;
  taskId?: string;
  topic?: string;
  resolvedEvidenceId?: string;
  resolvedEvidenceSource?: 'sent_email' | 'inbox_email' | 'calendar' | 'transaction';
  previousFollowUpAt?: string;
  previousNeedsDetail?: string;
}

export interface ProactiveActionState {
  status: 'pending' | 'acted' | 'ignored';
  chosenActionId?: string;
  chosenLabel?: string;
  resolvedAt?: string;
  mutedSender?: string;
}

export interface MessageCitation {
  id: string;
  url: string;
  title: string;
  domain: string;
  publisher?: string;
  snippet?: string;
}

export interface InlineCitationMark {
  charOffset: number;
  citationIds: string[];
}

export interface ChatMessage {
  id: string;
  sender: 'user' | 'haven' | 'system';
  text: string;
  timestamp: string;
  reaction?: string;
  citations?: MessageCitation[];
  citationMarks?: InlineCitationMark[];
  kind?:
    | 'text'
    | 'browser_progress'
    | 'approval'
    | 'receipt'
    | 'connect_prompt'
    | 'credential_prompt'
    | 'two_factor_prompt';
  isProactive?: boolean;
  proactiveSource?:
    | 'calendar'
    | 'gmail'
    | 'reminder'
    | 'memory'
    | 'morning_brief'
    | 'finance'
    | 'task'
    | 'task_resolved'
    | 'correction';
  quickReplies?: string[];
  proactiveActions?: ProactiveAction[];
  proactiveActionState?: ProactiveActionState;
  proactiveMeta?: ProactiveMeta;
  memoryUpdates?: Array<{
    op: 'added' | 'updated' | 'deleted';
    id: string;
    title: string;
    category?: MemoryCategory;
  }>;
  browserSteps?: Array<{
    id: string;
    label: string;
    status: 'running' | 'done' | 'paused';
    url?: string;
    privacyTag?: string;
  }>;
  browserCompleted?: boolean;
  manualSignInSite?: { siteName: string; domain: string };
  frame?: BrowserFrame;
  approval?: ApprovalRequest;
  connectPrompt?: ConnectPromptCard;
  locationPrompt?: boolean;
  credentialPrompt?: CredentialPromptCard;
  twoFactorPrompt?: TwoFactorPromptCard;
  receipt?: ReceiptCard;
}

export interface VMState {
  vmId: string | null;
  status: VMStatus;
  region: string;
  isolationType: string;
  bootedAt: string | null;
  idleSecondsRemaining: number | null;
  currentUrl: string | null;
  currentTitle: string | null;
  activeDomains: string[];
  memoryWipedCount: number;
  lastFrame: BrowserFrame | null;
  silent?: boolean;
}

export type MemoryCategory = 'task' | 'goal' | 'person' | 'preference' | 'plan' | 'idea' | 'lesson';

export type GoalArea =
  | 'health'
  | 'finance'
  | 'career'
  | 'home'
  | 'travel'
  | 'relationships'
  | 'interests'
  | 'everyday';

export interface MemoryItem {
  id: string;
  category: MemoryCategory;
  title: string;
  detail: string;
  goalArea?: GoalArea;
  subject?: string;
  relevantDate?: string;
  status?: 'active' | 'done';
  followUpAt?: string;
  lastFollowedUpAt?: string;
  needsDetail?: string;
  slug?: string;
  links?: string[];
  source: 'learned' | 'manual';
  createdAt: string;
  updatedAt: string;
}

export interface HavenIdea {
  id: string;
  title: string;
  whyItFits: string;
  actionLabel: string;
  prompt: string;
  area: GoalArea;
  source: 'personalized' | 'starter';
  createdAt: string;
}

export interface BrainNoteSummary {
  path: string; // e.g. 'SOUL.md', 'MEMORY.md', 'people/jake.md', 'tasks/renew-passport.md'
  title: string;
  folder: string; // 'system' | 'hub' | 'tasks' | 'goals' | 'people' | 'plans' | 'preferences' | 'lessons' | 'notes' | 'custom'
  kind: 'system' | 'hub' | 'memory' | 'custom';
  readOnly: boolean;
  memoryId?: string;
  links: string[];
  backlinks: string[];
  updatedAt: string;
  content: string;
}

export interface BrainSweepSummary {
  sweptAt: string;
  deleted: number;
  updated: number;
  linked: number;
  merged: number;
}

export type GuideSection = 'soul' | 'proactive' | 'reflection';

export interface CustomBehaviorRule {
  id: string;
  section: GuideSection;
  text: string;
  source: 'chat' | 'manual';
  createdAt: string;
  updatedAt: string;
}

export interface BrainSnapshot {
  notes: BrainNoteSummary[];
  customRules?: CustomBehaviorRule[];
  stats: {
    totalNotes: number;
    userNotes: number;
    totalLinks: number;
  };
  lastSweepAt?: string;
  lastSweepSummary?: BrainSweepSummary;
}

export interface IntegrationReadiness {
  googleConfigured: boolean;
  googleRedirectUri?: string;
  hasGoogleOAuthTokens?: boolean;
  plaidConfigured: boolean;
  plaidEnv: string;
  hasPlaidItems?: boolean;
  lanUrls: string[];
  publicUrl: string | null;
}

export interface WorkspaceAccountSummary {
  id: string;
  handle: string;
  displayName: string;
  role: 'owner' | 'tester';
  createdAt?: string;
  lastActiveAt?: string;
}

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

export interface PushStatus {
  publicKey: string;
  subscribers: number;
}
