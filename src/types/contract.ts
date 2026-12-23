/**
 * Shared API & WebSocket contract types for Krikbuzz Live.
 * Mirrors the mandatory backend contract so Phases 2–5 plug in cleanly
 * without modifying UI components.
 */

export type MatchStatus = 'upcoming' | 'live' | 'innings_break' | 'completed';

export type PredictionBucket = '0-5' | '6-10' | '11+';

export type ExtraType = 'wide' | 'noball' | 'bye' | 'legbye';

export type UserRole = 'fan' | 'admin';

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  createdAt?: string;
}

export interface AuthResponse {
  token: string;
  user: UserProfile;
}

export interface HealthResponse {
  status: 'ok';
}

export interface TeamInfo {
  code: string;
  name: string;
  shortName: string;
  color: string;
}

export interface MatchSummary {
  id: string;
  title: string;
  series: string;
  format: 'T20I' | 'ODI' | 'T20';
  venue: string;
  status: MatchStatus;
  totalOvers: number;
  inningsCount: number;
  toss: string;
  startTime: string;
  teams: [TeamInfo, TeamInfo];
  targetScore?: number | null;
  resultText?: string | null;
  lastSeq: number;
  currentInnings: 1 | 2;
  battingTeamCode: string;
  bowlingTeamCode: string;
}

/**
 * Every delivery delivered over REST replay or WebSocket MUST include
 * { type: 'ball', seq: number } with strictly increasing integer seq per match.
 */
export interface BallEvent {
  type: 'ball';
  seq: number;
  id: string;
  matchId: string;
  innings: 1 | 2;
  over: number; // 0-indexed over number (e.g. 14 means 14.x, displayed as Over 15)
  ballInOver: number; // 1–6 for legal balls; repeats current count on wides/no-balls
  isLegal: boolean;
  battingTeam: string;
  bowlingTeam: string;
  striker: string;
  nonStriker: string;
  bowler: string;
  runsOffBat: number;
  extraRuns: number;
  totalRuns: number;
  extraType?: ExtraType | null;
  isBoundaryFour: boolean;
  isBoundarySix: boolean;
  isWicket: boolean;
  wicketType?: string | null;
  dismissedBatter?: string | null;
  fielder?: string | null;
  commentary: string;
  commentarySource?: 'ai' | 'fallback' | 'preview';
  timestamp: string;
}

export interface ReplayBallsResponse {
  balls: BallEvent[];
}

export interface PredictionRecord {
  id: string;
  matchId: string;
  userId: string;
  innings: 1 | 2;
  over: number; // 1-indexed over number being predicted (e.g., 16 for overs 15.0–15.6)
  bucket: PredictionBucket;
  status: 'pending' | 'locked' | 'scored';
  actualRuns?: number;
  actualBucket?: PredictionBucket;
  pointsAwarded?: 0 | 3 | 10;
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  exactHits: number;
  adjacentHits: number;
  predictionsCount: number;
  streak: number;
}

export interface ChatMessage {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  userRole: UserRole;
  text: string;
  createdAt: string;
  moderationStatus?: 'approved' | 'rejected' | 'pending';
}

export interface ChatPagination {
  limit: number;
  hasMore: boolean;
  nextBefore: string | null;
  nextBeforeId: string | null;
}

export interface ChatModerationInfo {
  mode: 'gemini' | 'fallback_rules';
  aiEnabled: boolean;
}

export interface ChatRateLimitInfo {
  limit: number;
  remaining: number;
  windowSeconds: number;
}

export interface ChatHistoryResponse {
  messages: ChatMessage[];
  pagination: ChatPagination;
  moderation: ChatModerationInfo;
}

export interface SendChatResponse {
  message: ChatMessage;
  rateLimit?: ChatRateLimitInfo;
  moderation?: ChatModerationInfo;
  deduplicated?: boolean;
}

export interface AskMatchCitation {
  label: string;
  value: string;
}

export interface AskMatchResponse {
  answer: string;
  grounded: boolean;
  refusalReason?: string;
  citations?: AskMatchCitation[];
  source?: 'gemini' | 'deterministic' | 'preview';
  generatedAt?: string;
}

export interface AskMatchQAItem {
  id: string;
  matchId: string;
  dataMode: 'live' | 'preview';
  question: string;
  response: AskMatchResponse;
  askedAt: string;
}

export type LiveCommentarySource = 'ai' | 'fallback';

export interface LiveCommentaryRecord {
  id: string;
  matchId: string;
  ballSeq: number;
  innings: 1 | 2;
  overNumber: number; // 0-indexed over number matching BallEvent.over
  contextLabel: string;
  commentary: string;
  source: LiveCommentarySource;
  createdAt: string;
}

export interface CommentaryHistoryResponse {
  commentary: LiveCommentaryRecord[];
  lastSeq: number;
}

export interface ScoreboardSnapshot {
  matchId: string;
  status: MatchStatus;
  currentInnings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  totalRuns: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: ExtrasBreakdown;
  striker: string | null;
  nonStriker: string | null;
  bowler: string | null;
  targetScore: number | null;
  runsNeeded: number | null;
  ballsRemaining: number | null;
  requiredRunRate: number | null;
  resultText: string | null;
  lastSeq: number;
}

export interface SimulateBallRequest {
  outcome?:
    | 'auto'
    | 'dot'
    | 'single'
    | 'double'
    | 'triple'
    | 'four'
    | 'six'
    | 'wicket'
    | 'wide'
    | 'noball';
}

export interface SimulateBallResponse {
  ball: BallEvent;
  match: MatchSummary;
  scoreboard: ScoreboardSnapshot;
}

export interface MatchDetailResponse {
  match: MatchSummary;
  scoreboard: ScoreboardSnapshot;
}

export interface PredictionWindow {
  matchId: string;
  matchStatus: MatchStatus;
  currentInnings: 1 | 2;
  currentOver: number;
  ballsInCurrentOver: number;
  nextOpenOver: number | null;
  lockedOvers: number[];
  isOpen: boolean;
}

export type WebSocketInboundMessage =
  | BallEvent
  | { type: 'match_state'; matchId: string; match: MatchSummary; scoreboard: ScoreboardSnapshot }
  | { type: 'match_reset'; matchId: string; match: MatchSummary; scoreboard: ScoreboardSnapshot }
  | { type: 'replay_start'; matchId: string; fromSeq: number; count: number }
  | { type: 'replay_end'; matchId: string; lastSeq: number }
  | { type: 'chat'; matchId?: string; message: ChatMessage }
  | { type: 'prediction_submitted'; matchId: string; innings: 1 | 2; over: number }
  | { type: 'prediction_locked'; matchId: string; innings: 1 | 2; over: number }
  | {
      type: 'prediction_scored';
      matchId: string;
      innings: 1 | 2;
      over: number;
      actualRuns?: number;
      actualBucket?: PredictionBucket;
      scoredCount?: number;
    }
  | { type: 'leaderboard_updated'; matchId: string; leaderboard: LeaderboardEntry[] }
  | { type: 'commentary'; matchId: string; commentary: LiveCommentaryRecord }
  | { type: 'error'; message: string };

export type StreamStatus =
  | 'preview'
  | 'connecting'
  | 'replaying'
  | 'live'
  | 'reconnecting'
  | 'offline'
  | 'error';

export type AppTab = 'match' | 'scorecard' | 'predict' | 'chat' | 'ask';

export type PageRoute =
  | 'home'
  | 'matches'
  | 'match'
  | 'predictions'
  | 'leaderboard'
  | 'community'
  | 'ask'
  | 'admin'
  | 'settings'
  | 'login'
  | 'signup';

export type LeaderboardScope = 'match' | 'weekly';

export type PreviewViewState = 'ready' | 'loading' | 'reconnecting' | 'error' | 'empty';

/** Derived cricket scorecard structures computed purely from BallEvent[] */
export interface BatterLine {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  isOut: boolean;
  dismissal: string;
  isOnStrike: boolean;
  isAtCrease: boolean;
}

export interface BowlerLine {
  name: string;
  legalBalls: number;
  overs: string;
  maidens: number;
  runsConceded: number;
  wickets: number;
  economy: number;
  wides: number;
  noBalls: number;
  isCurrent: boolean;
}

export interface ExtrasBreakdown {
  total: number;
  wides: number;
  noBalls: number;
  byes: number;
  legByes: number;
}

export interface FallOfWicket {
  wicketNumber: number;
  score: number;
  overs: string;
  batter: string;
  bowler: string;
  method: string;
}

export interface OverSummary {
  innings: 1 | 2;
  overNumber: number; // 1-indexed display number (1..20)
  overIndex: number; // 0-indexed internal index
  bowler: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  isComplete: boolean;
  bucket: PredictionBucket;
  balls: BallEvent[];
}

export interface PartnershipInfo {
  runs: number;
  balls: number;
  batters: string[];
}

export interface InningsScorecard {
  innings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  totalRuns: number;
  wickets: number;
  legalBalls: number;
  oversDisplay: string;
  runRate: number;
  dotBalls: number;
  totalFours: number;
  totalSixes: number;
  partnership: PartnershipInfo;
  extras: ExtrasBreakdown;
  batters: BatterLine[];
  bowlers: BowlerLine[];
  fallOfWickets: FallOfWicket[];
  overSummaries: OverSummary[];
  currentStriker: string | null;
  currentNonStriker: string | null;
  currentBowler: string | null;
}

export interface MatchComputedState {
  innings: Partial<Record<1 | 2, InningsScorecard>>;
  activeInnings: 1 | 2;
  currentScorecard: InningsScorecard | null;
  firstInningsTotal: number | null;
  target: number | null;
  runsNeeded: number | null;
  ballsRemaining: number | null;
  requiredRunRate: number | null;
  lastSeq: number;
}

export interface AICommentaryItem {
  id: string;
  matchId: string;
  contextLabel: string;
  text: string;
  timestamp: string;
  isDemo: boolean;
}

export interface NotificationItem {
  id: string;
  title: string;
  detail: string;
  time: string;
  read: boolean;
}

export interface AdminUserSummary {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  predictions: number;
  status: 'active' | 'restricted';
}

