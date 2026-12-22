import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeDatabase, query } from '../../config/database.ts';

const __filename = fileURLToPath(import.meta.url);

export async function seedMatches(): Promise<void> {
  const matches = [
    {
      id: 'demo',
      title: 'India vs Australia',
      team_a: 'IND',
      team_b: 'AUS',
      team_a_name: 'India',
      team_b_name: 'Australia',
      team_a_color: '#38BDF8',
      team_b_color: '#FACC15',
      format: 'T20I',
      tournament: '2nd T20I · Bilateral Series',
      venue: 'Wankhede Stadium, Mumbai',
      status: 'live',
      total_overs: 20,
      innings_count: 2,
      toss: 'Australia won the toss and elected to bat first',
      start_time: '19:00 IST',
      current_innings: 1,
      batting_team_code: 'AUS',
      bowling_team_code: 'IND',
    },
    {
      id: 'eng-sa-odi',
      title: 'England vs South Africa',
      team_a: 'ENG',
      team_b: 'RSA',
      team_a_name: 'England',
      team_b_name: 'South Africa',
      team_a_color: '#60A5FA',
      team_b_color: '#22C55E',
      format: 'ODI',
      tournament: '1st ODI · Evening Fixture',
      venue: "Lord's, London",
      status: 'upcoming',
      total_overs: 50,
      innings_count: 2,
      toss: 'Toss at 12:30 BST',
      start_time: 'Today · 13:00 BST',
      current_innings: 1,
      batting_team_code: 'ENG',
      bowling_team_code: 'RSA',
    },
    {
      id: 'nz-pak-t20',
      title: 'New Zealand vs Pakistan',
      team_a: 'NZ',
      team_b: 'PAK',
      team_a_name: 'New Zealand',
      team_b_name: 'Pakistan',
      team_a_color: '#94A3B8',
      team_b_color: '#10B981',
      format: 'T20I',
      tournament: '3rd T20I · Eden Park Series',
      venue: 'Eden Park, Auckland',
      status: 'upcoming',
      total_overs: 20,
      innings_count: 2,
      toss: 'Toss at 18:30 NZDT',
      start_time: 'Tomorrow · 19:00 NZDT',
      current_innings: 1,
      batting_team_code: 'NZ',
      bowling_team_code: 'PAK',
    },
  ];

  for (const m of matches) {
    await query(
      `INSERT INTO matches (
        id, title, team_a, team_b, team_a_name, team_b_name, team_a_color, team_b_color,
        format, tournament, venue, status, total_overs, innings_count, toss, start_time,
        current_innings, batting_team_code, bowling_team_code
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8,
        $9, $10, $11, $12, $13, $14, $15, $16,
        $17, $18, $19
      )
      ON CONFLICT (id) DO NOTHING`,
      [
        m.id,
        m.title,
        m.team_a,
        m.team_b,
        m.team_a_name,
        m.team_b_name,
        m.team_a_color,
        m.team_b_color,
        m.format,
        m.tournament,
        m.venue,
        m.status,
        m.total_overs,
        m.innings_count,
        m.toss,
        m.start_time,
        m.current_innings,
        m.batting_team_code,
        m.bowling_team_code,
      ]
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  seedMatches()
    .then(() => {
      console.log('[seed] Seeded matches (no synthetic continuous balls created in Phase 2).');
    })
    .catch((err) => {
      console.error('[seed] Failed:', err instanceof Error ? err.message : err);
      process.exitCode = 1;
    })
    .finally(() => closeDatabase());
}
