import { describe, it, expect } from 'vitest';
import { tradingDay } from '../../accounts/account-rules';
import { buildDemoDataset } from './generate';
import { DEMO_PAYOUT_ACCOUNT, DEMO_PAYOUT_MIN_DAYS_AGO, demoPayoutDay, payoutDate } from './payout';

// Dates fixes passées au générateur (aucune lecture de l'horloge) : plusieurs runs, dont un lundi et un début de mois.
const RUNS = ['2026-11-26T20:00:00Z', '2026-12-01T08:00:00Z', '2027-01-04T07:30:00Z', '2026-10-21T12:00:00Z'];

describe('payout passé du compte démo funded (#1248)', () => {
  for (const iso of RUNS) {
    it(`run du ${iso} : une séance Tradeify passée, au moins ${DEMO_PAYOUT_MIN_DAYS_AGO} jours avant, suivie d'autres séances`, () => {
      const now = new Date(iso);
      const { days } = buildDemoDataset(now);
      const day = demoPayoutDay(days);
      expect(day).not.toBeNull();
      const sessions = days.filter((d) => d.account === DEMO_PAYOUT_ACCOUNT && d.trades.length).map((d) => tradingDay(d.trades[0].tradedAt));
      expect(sessions).toContain(day);
      expect(sessions.some((s) => s > day!)).toBe(true);
      expect(day! < tradingDay(now)).toBe(true);
      const payoutSession = days.find((d) => d.account === DEMO_PAYOUT_ACCOUNT && d.trades.length && tradingDay(d.trades[0].tradedAt) === day)!;
      expect(payoutSession.daysAgo).toBeGreaterThanOrEqual(DEMO_PAYOUT_MIN_DAYS_AGO);
    });
  }

  it('aucune séance assez ancienne : pas de payout (comme avant)', () => {
    const { days } = buildDemoDataset(new Date(RUNS[0]));
    expect(demoPayoutDay(days.filter((d) => d.daysAgo < DEMO_PAYOUT_MIN_DAYS_AGO))).toBeNull();
  });

  it('colonne @db.Date : minuit UTC de la journée', () => {
    expect(payoutDate('2026-11-12').toISOString()).toBe('2026-11-12T00:00:00.000Z');
  });
});
