import { tradingDay } from '../../accounts/account-rules';
import type { AccountKey } from './config';
import type { DemoDay } from './model';

/**
 * Payout passé du compte démo funded (#1248) : la démo montre l'état « figé depuis ton payout du
 * JJ/MM/AAAA » (`locks_on_first_payout`, #696) et un cycle de payout qui repart de cette date.
 * Module PUR (le seed tourne sous tsx).
 */
export const DEMO_PAYOUT_ACCOUNT: AccountKey = 'tradeify';
/** Le payout date d'au moins ce nombre de jours : il reste des séances après lui (cycle non vide). */
export const DEMO_PAYOUT_MIN_DAYS_AGO = 14;

/**
 * Journée de trading (`AAAA-MM-JJ`) du dernier payout reçu : la plus récente séance du compte
 * datée d'au moins `DEMO_PAYOUT_MIN_DAYS_AGO` jours, suivie d'au moins une autre séance. `null`
 * si le tirage n'en offre pas (aucun payout, comme avant).
 */
export function demoPayoutDay(days: readonly DemoDay[]): string | null {
  const sessions = days
    .filter((d) => d.account === DEMO_PAYOUT_ACCOUNT && d.trades.length > 0)
    .map((d) => ({ daysAgo: d.daysAgo, day: tradingDay(d.trades[0].tradedAt) }));
  const after = (daysAgo: number) => sessions.some((s) => s.daysAgo < daysAgo);
  const pick = sessions
    .filter((s) => s.daysAgo >= DEMO_PAYOUT_MIN_DAYS_AGO && after(s.daysAgo))
    .sort((a, b) => a.daysAgo - b.daysAgo)[0];
  return pick?.day ?? null;
}

/** Valeur de `TradingAccount.lastPayoutAt` (colonne `@db.Date`) pour une journée `AAAA-MM-JJ`. */
export const payoutDate = (day: string) => new Date(`${day}T00:00:00.000Z`);
