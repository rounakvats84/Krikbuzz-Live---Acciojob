import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { db, closeDb } from '../config/db.js';
import { matches, users } from './schema.js';

export const SEEDED_ACCOUNTS = {
  fan: {
    email: 'fan@krikbuzz.test',
    password: 'FanPass123!',
    name: 'Aarav Fan',
    role: 'fan' as const,
  },
  admin: {
    email: 'admin@krikbuzz.test',
    password: 'AdminPass123!',
    name: 'Match Referee Admin',
    role: 'admin' as const,
  },
};

export async function ensureSeedData(): Promise<void> {
  // 1. Seed deterministic Fan and Admin accounts idempotently
  for (const acct of [SEEDED_ACCOUNTS.fan, SEEDED_ACCOUNTS.admin]) {
    const normalizedEmail = acct.email.toLowerCase();
    const existing = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .limit(1);

    if (existing.length === 0) {
      const passwordHash = await bcrypt.hash(acct.password, 10);
      await db
        .insert(users)
        .values({
          email: normalizedEmail,
          passwordHash,
          name: acct.name,
          role: acct.role,
        })
        .onConflictDoNothing({ target: users.email });
    }
  }

  // 2. Seed primary looping demo match and secondary admin-test match idempotently
  await db
    .insert(matches)
    .values([
      {
        id: 'demo',
        title: 'Mumbai Mavericks vs Chennai Chargers — Live T5 Clash',
        teamA: 'Mumbai Mavericks',
        teamB: 'Chennai Chargers',
        oversPerInnings: 5,
        cycle: 1,
        innings: 1,
        currentOver: 1,
        legalBallsInOver: 0,
        overStarted: false,
        runs: 0,
        wickets: 0,
        target: null,
        status: 'live',
        lastSeq: 0,
      },
      {
        id: 'ind-aus-t20',
        title: 'India XI vs Australia XI — Admin Simulation Arena',
        teamA: 'India XI',
        teamB: 'Australia XI',
        oversPerInnings: 5,
        cycle: 1,
        innings: 1,
        currentOver: 1,
        legalBallsInOver: 0,
        overStarted: false,
        runs: 0,
        wickets: 0,
        target: null,
        status: 'live',
        lastSeq: 0,
      },
    ])
    .onConflictDoNothing({ target: matches.id });
}

// Allow running directly via `npm run db:seed`
const isDirectRun =
  typeof process.argv[1] === 'string' &&
  (process.argv[1].endsWith('seed.ts') || process.argv[1].endsWith('seed.js'));

if (isDirectRun) {
  ensureSeedData()
    .then(() => {
      console.log('[seed] Seeded deterministic accounts and matches successfully.');
    })
    .catch((err) => {
      console.error('[seed] Failed:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await closeDb();
    });
}
