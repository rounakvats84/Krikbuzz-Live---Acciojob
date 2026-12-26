export type UserRole = 'fan' | 'admin';
export type MatchStatus = 'live' | 'innings_break' | 'completed';
export type ExtrasType = 'wide' | 'no_ball' | 'bye' | 'leg_bye';
export type PredictionBucket = '0-5' | '6-10' | '11+';
export type PredictionStatus = 'pending' | 'scored';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface ScoreAfterSnapshot {
  runs: number;
  wickets: number;
  oversDisplay: string;
  target: number | null;
  innings: number;
  status: MatchStatus;
}

export interface InningsHighlight {
  title: string;
  detail: string;
  seq: number;
  ballLabel: string;
}

export interface MatchItem {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  oversPerInnings: number;
  cycle: number;
  innings: number;
  currentOver: number;
  legalBallsInOver: number;
  overStarted: boolean;
  runs: number;
  wickets: number;
  target: number | null;
  status: MatchStatus;
  lastSeq: number;
  oversDisplay: string;
  innings1Summary: string | null;
  innings2Summary: string | null;
  innings1Highlights?: InningsHighlight[] | null;
  innings2Highlights?: InningsHighlight[] | null;
  updatedAt: string;
}

export interface BallItem {
  id: string;
  matchId: string;
  cycle: number;
  seq: number;
  innings: number;
  over: number;
  ballInOver: number;
  legalBallNumber: number;
  isLegal: boolean;
  runsOffBat: number;
  extrasRuns: number;
  totalRuns: number;
  extrasType: ExtrasType | null;
  isWicket: boolean;
  wicketType: string | null;
  batter: string;
  bowler: string;
  scoreAfter: ScoreAfterSnapshot;
  commentary: string | null;
  createdAt: string;
}

export interface PredictionItem {
  id: string;
  matchId: string;
  cycle: number;
  userId: string;
  innings: number;
  over: number;
  bucket: PredictionBucket;
  pointsAwarded: number;
  status: PredictionStatus;
  createdAt: string;
  scoredAt: string | null;
  actualRuns?: number;
}

export interface ScoredPredictionEventItem {
  userId: string;
  predictionId: string;
  bucket: PredictionBucket;
  pointsAwarded: number;
}

export interface LeaderboardEntry {
  userId: string;
  userName: string;
  totalPoints: number;
  correctCount: number;
  nearCount: number;
  totalPredictions: number;
  earliestPredictedAt: string | null;
}

export interface ChatMessageItem {
  id: string;
  matchId: string;
  cycle: number;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export interface AskCitation {
  seq: number;
  label: string;
  summary: string;
}

export interface AskMatchResult {
  status: 'answered' | 'insufficient_evidence';
  answer: string;
  citedSeqs: number[];
  citations: AskCitation[];
  asOfSeq: number;
}

export type WsFrame =
  | { type: 'ball'; matchId: string; ball: BallItem; match: MatchItem }
  | { type: 'commentary_update'; matchId: string; seq: number; commentary: string }
  | { type: 'chat'; matchId: string; message: ChatMessageItem }
  | {
      type: 'leaderboard_update';
      matchId: string;
      cycle: number;
      entries: LeaderboardEntry[];
      leaderboard?: LeaderboardEntry[];
      cycleEntries?: LeaderboardEntry[];
    }
  | {
      type: 'predictions_scored';
      matchId: string;
      cycle: number;
      innings: number;
      over: number;
      actualRuns: number;
      actualBucket: PredictionBucket;
      results: ScoredPredictionEventItem[];
    }
  | { type: 'match_state'; matchId: string; match: MatchItem }
  | { type: 'cycle_reset'; matchId: string; cycle: number; message: string }
  | {
      type: 'innings_summary';
      matchId: string;
      cycle: number;
      innings: number;
      summary: string;
      highlights?: InningsHighlight[];
    }
  | { type: 'error'; matchId: string; code: string; retryable: boolean; message: string };

export type ConnectionStatus = 'connecting' | 'live' | 'reconnecting' | 'disconnected';
