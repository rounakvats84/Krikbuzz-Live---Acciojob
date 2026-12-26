import type { DeliveryInput } from './cricketRules.js';

export interface ScriptedDelivery extends DeliveryInput {
  batter: string;
  bowler: string;
}

export interface MatchScript {
  title: string;
  teamA: string;
  teamB: string;
  teamABatters: string[];
  teamABowlers: string[];
  teamBBatters: string[];
  teamBBowlers: string[];
  innings1: DeliveryInput[];
  innings2: DeliveryInput[];
}

export const MATCH_SCRIPTS: MatchScript[] = [
  {
    title: 'Mumbai Mavericks vs Chennai Chargers — Live T5 Clash',
    teamA: 'Mumbai Mavericks',
    teamB: 'Chennai Chargers',
    teamABatters: [
      'R. Sharma',
      'I. Kishan',
      'S. Yadav',
      'H. Pandya',
      'T. Varma',
      'T. David',
      'N. Wadhera',
      'P. Chawla',
      'J. Bumrah',
      'G. Coetzee',
      'A. Madhwal',
    ],
    teamABowlers: ['J. Bumrah', 'G. Coetzee', 'H. Pandya', 'P. Chawla', 'A. Madhwal'],
    teamBBatters: [
      'R. Gaikwad',
      'D. Conway',
      'S. Dube',
      'R. Jadeja',
      'MS Dhoni',
      'D. Mitchell',
      'M. Ali',
      'S. Thakur',
      'D. Chahar',
      'M. Pathirana',
      'T. Deshpande',
    ],
    teamBBowlers: ['D. Chahar', 'T. Deshpande', 'R. Jadeja', 'M. Pathirana', 'S. Thakur'],
    // 5 overs (30 legal balls + 2 extras = 32 deliveries), total = 54/4 -> target 55
    innings1: [
      // Over 1 (9 runs: 1, 4, 0, WD, 2, 1, 0)
      { runs: 1 },
      { runs: 4 },
      { runs: 0 },
      { runs: 0, extrasType: 'wide' },
      { runs: 2 },
      { runs: 1 },
      { runs: 0 },
      // Over 2 (13 runs, 1 wkt: 6, 1, W, 4, 0, 2)
      { runs: 6 },
      { runs: 1 },
      { runs: 0, isWicket: true, wicketType: 'caught' },
      { runs: 4 },
      { runs: 0 },
      { runs: 2 },
      // Over 3 (5 runs, 1 wkt: 0, 1, 0, W, 1, LB 1 -> wait 3 runs; let's make it 4 runs: 1, 0, W, 1, 2, 0)
      { runs: 1 },
      { runs: 0 },
      { runs: 0, isWicket: true, wicketType: 'bowled' },
      { runs: 1 },
      { runs: 2 },
      { runs: 0 },
      // Over 4 (15 runs, 1 wkt: NB+4, 1, 6, 0, W, 2, 1)
      { runs: 4, extrasType: 'no_ball' },
      { runs: 1 },
      { runs: 6 },
      { runs: 0 },
      { runs: 0, isWicket: true, wicketType: 'lbw' },
      { runs: 2 },
      { runs: 1 },
      // Over 5 (13 runs, 1 wkt: 4, 2, 0, 6, W, 1)
      { runs: 4 },
      { runs: 2 },
      { runs: 0 },
      { runs: 6 },
      { runs: 0, isWicket: true, wicketType: 'caught' },
      { runs: 1 },
    ],
    // Target 55: thrilling chase finishing on Over 5 Ball 5!
    innings2: [
      // Over 1 (11 runs: 4, 0, 1, 4, 2, 0)
      { runs: 4 },
      { runs: 0 },
      { runs: 1 },
      { runs: 4 },
      { runs: 2 },
      { runs: 0 },
      // Over 2 (12 runs, 1 wkt: 1, 6, W, 0, 4, 1)
      { runs: 1 },
      { runs: 6 },
      { runs: 0, isWicket: true, wicketType: 'caught' },
      { runs: 0 },
      { runs: 4 },
      { runs: 1 },
      // Over 3 (5 runs, 1 wkt: 0, 1, WD, 0, W, 2, 1)
      { runs: 0 },
      { runs: 1 },
      { runs: 0, extrasType: 'wide' },
      { runs: 0 },
      { runs: 0, isWicket: true, wicketType: 'bowled' },
      { runs: 2 },
      { runs: 1 },
      // Over 4 (14 runs, 1 wkt: 4, 2, 6, 0, W, 2)
      { runs: 4 },
      { runs: 2 },
      { runs: 6 },
      { runs: 0 },
      { runs: 0, isWicket: true, wicketType: 'run_out' },
      { runs: 2 },
      // Over 5 (needs 13 off 6 -> 1, NB+2, 4, 0, 6 = 14 -> chase complete on 5th ball!)
      { runs: 1 },
      { runs: 2, extrasType: 'no_ball' },
      { runs: 4 },
      { runs: 0 },
      { runs: 6 },
      { runs: 2 },
    ],
  },
  {
    title: 'Bengaluru Blasters vs Kolkata Knights — Super T5 Night',
    teamA: 'Bengaluru Blasters',
    teamB: 'Kolkata Knights',
    teamABatters: [
      'V. Kohli',
      'F. du Plessis',
      'R. Patidar',
      'G. Maxwell',
      'D. Karthik',
      'C. Green',
      'M. Lomror',
      'K. Sharma',
      'M. Siraj',
      'Y. Dayal',
      'L. Ferguson',
    ],
    teamABowlers: ['M. Siraj', 'L. Ferguson', 'C. Green', 'K. Sharma', 'Y. Dayal'],
    teamBBatters: [
      'P. Salt',
      'S. Narine',
      'S. Iyer',
      'R. Singh',
      'A. Russell',
      'V. Iyer',
      'R. Singh Jr',
      'M. Starc',
      'H. Rana',
      'V. Chakravarthy',
      'S. Sharma',
    ],
    teamBBowlers: ['M. Starc', 'H. Rana', 'S. Narine', 'V. Chakravarthy', 'A. Russell'],
    innings1: [
      // Over 1 (12 runs: 4, 2, 0, 6, 0, 0)
      { runs: 4 },
      { runs: 2 },
      { runs: 0 },
      { runs: 6 },
      { runs: 0 },
      { runs: 0 },
      // Over 2 (8 runs, 1 wkt: 1, WD, 0, 4, W, 1, 1)
      { runs: 1 },
      { runs: 0, extrasType: 'wide' },
      { runs: 0 },
      { runs: 4 },
      { runs: 0, isWicket: true, wicketType: 'caught' },
      { runs: 1 },
      { runs: 1 },
      // Over 3 (4 runs, 1 wkt: 0, 1, 1, W, 0, 2)
      { runs: 0 },
      { runs: 1 },
      { runs: 1, extrasType: 'leg_bye' },
      { runs: 0, isWicket: true, wicketType: 'stumped' },
      { runs: 0 },
      { runs: 2 },
      // Over 4 (16 runs: 6, 1, 4, NB+1, 2, 0, 1)
      { runs: 6 },
      { runs: 1 },
      { runs: 4 },
      { runs: 1, extrasType: 'no_ball' },
      { runs: 2 },
      { runs: 0 },
      { runs: 1 },
      // Over 5 (11 runs, 1 wkt: 2, 4, W, 1, 4, 0) -> Total 51/3, target 52
      { runs: 2 },
      { runs: 4 },
      { runs: 0, isWicket: true, wicketType: 'bowled' },
      { runs: 1 },
      { runs: 4 },
      { runs: 0 },
    ],
    innings2: [
      // Over 1 (14 runs: 6, 4, 0, 1, 2, 1)
      { runs: 6 },
      { runs: 4 },
      { runs: 0 },
      { runs: 1 },
      { runs: 2 },
      { runs: 1 },
      // Over 2 (5 runs, 2 wkts: W, 0, 2, W, 1, 2)
      { runs: 0, isWicket: true, wicketType: 'bowled' },
      { runs: 0 },
      { runs: 2 },
      { runs: 0, isWicket: true, wicketType: 'caught' },
      { runs: 1 },
      { runs: 2 },
      // Over 3 (9 runs: 1, WD, 4, 0, 2, 1, 0)
      { runs: 1 },
      { runs: 0, extrasType: 'wide' },
      { runs: 4 },
      { runs: 0 },
      { runs: 2 },
      { runs: 1 },
      { runs: 0 },
      // Over 4 (12 runs, 1 wkt: 6, 0, 1, W, 4, 1)
      { runs: 6 },
      { runs: 0 },
      { runs: 1 },
      { runs: 0, isWicket: true, wicketType: 'caught' },
      { runs: 4 },
      { runs: 1 },
      // Over 5 (needs 12 off 6 -> 2, 1, 4, 0, 2, 1 = 10 -> bowling side wins by 1 run!)
      { runs: 2 },
      { runs: 1 },
      { runs: 4 },
      { runs: 0 },
      { runs: 2 },
      { runs: 1 },
    ],
  },
  {
    title: 'Delhi Daredevils vs Hyderabad Hawks — Floodlight T5',
    teamA: 'Delhi Daredevils',
    teamB: 'Hyderabad Hawks',
    teamABatters: [
      'D. Warner',
      'J. Fraser-McGurk',
      'R. Pant',
      'T. Stubbs',
      'A. Patel',
      'A. Porel',
      'S. Hope',
      'K. Yadav',
      'M. Kumar',
      'K. Ahmed',
      'I. Sharma',
    ],
    teamABowlers: ['K. Ahmed', 'I. Sharma', 'A. Patel', 'K. Yadav', 'M. Kumar'],
    teamBBatters: [
      'T. Head',
      'A. Sharma',
      'A. Markram',
      'H. Klaasen',
      'N. Reddy',
      'A. Samad',
      'S. Ahmed',
      'P. Cummins',
      'B. Kumar',
      'T. Natarajan',
      'J. Unadkat',
    ],
    teamBBowlers: ['B. Kumar', 'P. Cummins', 'T. Natarajan', 'S. Ahmed', 'J. Unadkat'],
    innings1: [
      // Over 1 (5 runs: 0, 1, 0, 2, 1, 1)
      { runs: 0 },
      { runs: 1 },
      { runs: 0 },
      { runs: 2 },
      { runs: 1 },
      { runs: 1 },
      // Over 2 (14 runs: 4, 6, 0, 2, 1, 1)
      { runs: 4 },
      { runs: 6 },
      { runs: 0 },
      { runs: 2 },
      { runs: 1 },
      { runs: 1 },
      // Over 3 (8 runs, 1 wkt: 1, WD, 4, W, 0, 1, 1)
      { runs: 1 },
      { runs: 0, extrasType: 'wide' },
      { runs: 4 },
      { runs: 0, isWicket: true, wicketType: 'caught' },
      { runs: 0 },
      { runs: 1 },
      { runs: 1 },
      // Over 4 (11 runs, 1 wkt: 2, NB+2, 0, 4, W, 1, 1)
      { runs: 2 },
      { runs: 2, extrasType: 'no_ball' },
      { runs: 0 },
      { runs: 4 },
      { runs: 0, isWicket: true, wicketType: 'lbw' },
      { runs: 1 },
      { runs: 1 },
      // Over 5 (10 runs, 1 wkt: 1, 6, 0, W, 2, 1) -> Total 48/3, target 49
      { runs: 1 },
      { runs: 6 },
      { runs: 0 },
      { runs: 0, isWicket: true, wicketType: 'caught' },
      { runs: 2 },
      { runs: 1 },
    ],
    innings2: [
      // Over 1 (15 runs: 6, 4, 1, 4, 0, 0)
      { runs: 6 },
      { runs: 4 },
      { runs: 1 },
      { runs: 4 },
      { runs: 0 },
      { runs: 0 },
      // Over 2 (7 runs, 1 wkt: 1, 2, W, 1, 2, 1)
      { runs: 1 },
      { runs: 2 },
      { runs: 0, isWicket: true, wicketType: 'bowled' },
      { runs: 1 },
      { runs: 2 },
      { runs: 1 },
      // Over 3 (5 runs, 1 wkt: 0, 1, 0, 1, W, 3 -> bye 2 + 1)
      { runs: 0 },
      { runs: 1 },
      { runs: 0 },
      { runs: 1, extrasType: 'bye' },
      { runs: 0, isWicket: true, wicketType: 'caught' },
      { runs: 2 },
      // Over 4 (13 runs: 4, WD, 0, 6, 1, 1, 0)
      { runs: 4 },
      { runs: 0, extrasType: 'wide' },
      { runs: 0 },
      { runs: 6 },
      { runs: 1 },
      { runs: 1 },
      { runs: 0 },
      // Over 5 (needs 10 off 6 -> 2, 4, 0, 4 = 10 -> win in 4 balls!)
      { runs: 2 },
      { runs: 4 },
      { runs: 0 },
      { runs: 4 },
      { runs: 1 },
      { runs: 0 },
    ],
  },
];

export interface MatchLineups {
  teamABatters: string[];
  teamABowlers: string[];
  teamBBatters: string[];
  teamBBowlers: string[];
}

export const SECONDARY_MATCH_LINEUPS: Record<string, MatchLineups> = {
  'ind-aus-t20': {
    teamABatters: [
      'R. Sharma',
      'Y. Jaiswal',
      'V. Kohli',
      'S. Yadav',
      'R. Pant',
      'H. Pandya',
      'R. Jadeja',
      'A. Patel',
      'K. Yadav',
      'J. Bumrah',
      'A. Singh',
    ],
    teamABowlers: ['J. Bumrah', 'A. Singh', 'H. Pandya', 'A. Patel', 'K. Yadav'],
    teamBBatters: [
      'T. Head',
      'M. Marsh',
      'D. Warner',
      'G. Maxwell',
      'M. Stoinis',
      'T. David',
      'M. Wade',
      'P. Cummins',
      'M. Starc',
      'A. Zampa',
      'J. Hazlewood',
    ],
    teamBBowlers: ['M. Starc', 'J. Hazlewood', 'P. Cummins', 'A. Zampa', 'M. Stoinis'],
  },
};

export interface PriorInningsBall {
  isLegal: boolean;
  legalBallNumber: number;
  runsOffBat: number;
  extrasRuns: number;
  extrasType: string | null;
  isWicket: boolean;
  batter?: string | null;
}

export interface BattingOrderState {
  strikerIndex: number;
  nonStrikerIndex: number;
  nextBatterIndex: number;
  dismissedIndices: Set<number>;
}

/**
 * Computes authentic cricket batting state `(strikerIndex, nonStrikerIndex, nextBatterIndex)`
 * from prior deliveries in the same innings:
 * - Starts at (0, 1, 2)
 * - Rotates strike on odd runs ran between wickets (1, 3, etc.)
 * - Rotates strike at the end of every completed legal over (legalBallNumber === 6)
 * - Replaces any dismissed batter sequentially with `lineup[nextBatterIndex++]` — NEVER wraps via modulo
 */
export function computeBattingOrderState(
  batters: string[],
  priorBalls: PriorInningsBall[]
): BattingOrderState {
  let strikerIndex = 0;
  let nonStrikerIndex = batters.length > 1 ? 1 : 0;
  let nextBatterIndex = batters.length > 2 ? 2 : batters.length;
  const dismissedIndices = new Set<number>();

  for (const ball of priorBalls) {
    // 1. Handle dismissal first: replace the dismissed batter with nextBatterIndex
    if (ball.isWicket) {
      const dismissedSlot: 'striker' | 'nonStriker' =
        ball.batter &&
        batters[nonStrikerIndex] === ball.batter &&
        batters[strikerIndex] !== ball.batter
          ? 'nonStriker'
          : 'striker';

      const dismissedIdx = dismissedSlot === 'striker' ? strikerIndex : nonStrikerIndex;
      dismissedIndices.add(dismissedIdx);

      // Find next undismissed batter in strict batting order (never recycle dismissed batters)
      while (nextBatterIndex < batters.length && dismissedIndices.has(nextBatterIndex)) {
        nextBatterIndex += 1;
      }

      if (nextBatterIndex < batters.length) {
        if (dismissedSlot === 'striker') {
          strikerIndex = nextBatterIndex;
        } else {
          nonStrikerIndex = nextBatterIndex;
        }
        nextBatterIndex += 1;
      }
    }

    // 2. Strike rotation on odd runs run between wickets
    let runsRan = ball.runsOffBat;
    if (ball.extrasType === 'wide') {
      runsRan = Math.max(0, ball.extrasRuns - 1);
    } else if (ball.extrasType === 'bye' || ball.extrasType === 'leg_bye') {
      runsRan = ball.extrasRuns;
    }

    if (runsRan % 2 === 1) {
      const tmp = strikerIndex;
      strikerIndex = nonStrikerIndex;
      nonStrikerIndex = tmp;
    }

    // 3. End-of-over strike rotation after the 6th legal delivery
    if (ball.isLegal && ball.legalBallNumber === 6) {
      const tmp = strikerIndex;
      strikerIndex = nonStrikerIndex;
      nonStrikerIndex = tmp;
    }
  }

  return {
    strikerIndex,
    nonStrikerIndex,
    nextBatterIndex,
    dismissedIndices,
  };
}

export function getScriptForCycle(cycle: number): MatchScript {
  const idx = Math.abs(cycle - 1) % MATCH_SCRIPTS.length;
  return MATCH_SCRIPTS[idx]!;
}

export function getLineupsForMatch(matchId: string, cycle: number): MatchLineups {
  const dedicated = SECONDARY_MATCH_LINEUPS[matchId];
  if (dedicated) return dedicated;
  return getScriptForCycle(cycle);
}

export function getNextScriptedDelivery(params: {
  matchId?: string;
  cycle: number;
  innings: number;
  currentOver: number;
  wickets: number;
  deliveryIndexInInnings: number;
  priorInningsBalls?: PriorInningsBall[];
}): ScriptedDelivery {
  const script = getScriptForCycle(params.cycle);
  const lineups = params.matchId
    ? getLineupsForMatch(params.matchId, params.cycle)
    : script;
  const deliveries = params.innings === 1 ? script.innings1 : script.innings2;
  const batters = params.innings === 1 ? lineups.teamABatters : lineups.teamBBatters;
  const bowlers = params.innings === 1 ? lineups.teamBBowlers : lineups.teamABowlers;

  const template = deliveries[params.deliveryIndexInInnings] ?? {
    runs: [0, 1, 2, 4, 1, 6][params.deliveryIndexInInnings % 6]!,
  };

  let priorBalls = params.priorInningsBalls;
  if (!priorBalls) {
    // Reconstruct deterministic prior balls from the script up to deliveryIndexInInnings
    priorBalls = [];
    let legalCount = 0;
    for (let i = 0; i < params.deliveryIndexInInnings; i++) {
      const d = deliveries[i] ?? { runs: [0, 1, 2, 4, 1, 6][i % 6]! };
      const extrasType = d.extrasType ?? null;
      const isLegal = extrasType !== 'wide' && extrasType !== 'no_ball';
      if (isLegal) {
        legalCount = (legalCount % 6) + 1;
      }
      const runs = d.runs ?? 0;
      const runsOffBat =
        extrasType === 'wide' || extrasType === 'bye' || extrasType === 'leg_bye' ? 0 : runs;
      const extrasRuns =
        extrasType === 'wide' || extrasType === 'no_ball'
          ? 1 + (extrasType === 'wide' ? runs : 0)
          : extrasType === 'bye' || extrasType === 'leg_bye'
            ? Math.max(1, runs)
            : 0;

      priorBalls.push({
        isLegal,
        legalBallNumber: isLegal ? legalCount : legalCount % 6,
        runsOffBat,
        extrasRuns,
        extrasType,
        isWicket: Boolean(d.isWicket),
      });
    }
  }

  const battingState = computeBattingOrderState(batters, priorBalls);
  const bowlerIndex = Math.max(0, (params.currentOver - 1) % bowlers.length);

  return {
    ...template,
    batter: batters[battingState.strikerIndex] ?? batters[0]!,
    bowler: bowlers[bowlerIndex] ?? bowlers[0]!,
  };
}
