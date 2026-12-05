import { hashPassword } from '../auth/password-hashing';
import { Prisma, SessionStatus, AccountStatus, BrokerProvider, BrokerConnectionStatus } from '@prisma/client';
import { NEWS_SHIELD_DEFAULT_MINUTES, computeTradeStats, maxDrawdownOfTrades, type EcoResultAnalysis } from '@mtc/shared';
import { seedDefaultSetups } from '../setups/setups.defaults';
import { type AccountKey, APEX_DAILY_LOSS_LIMIT, DEMO_ACCOUNTS, DEMO_EMAIL, DEMO_NEAR_LIMIT, round2 } from './demo-data/config';
import { ONELINERS, PLANS, REFLECTIONS_GREEN, REFLECTIONS_RED, REFLECTION_REVENGE } from './demo-data/texts';
import { type DemoDay, type DemoStats, net } from './demo-data/model';
import { assertDemoCalendar, buildDemoDataset, dayAt } from './demo-data/generate';
import { PROFILE, isoWeek, setupRanking, usd } from './demo-data/reports';
import { tradingDay } from '../accounts/account-rules';
import { tradingDayStart } from '../session/active-session';
import { buildDemoRiskJournal, dayRiskLine, weekRiskNote } from './demo-data/prop-risk';
import { classifyEcoEvent } from '../eco-calendar/eco-calendar.impact';
import { assetsSignature } from '../eco-calendar/eco-release-analysis';
import { releaseGap } from '../eco-calendar/eco-calendar.gap';
import { seedDemoPush } from './demo-data/push';
import { DEMO_INCIDENT_ANALYSIS, LOST_DEMO_ACCOUNTS, buildLostDemoIncident, buildLostDemoTrades } from './demo-data/lost-accounts';
import { newsShieldExample } from './demo-data/news-shield-example';
import { DEMO_PAYOUT_ACCOUNT, demoPayoutDay, payoutDate } from './demo-data/payout';
import { stopWidenedExample } from './demo-data/stop-widened-example';
import { DEMO_MUTED_DETECTOR, behaviorAlertsExample } from './demo-data/behavior-alerts-example';
import { sessionContractExample } from './demo-data/session-contract-example';
import { newsWindowStats } from '../debrief/debrief-news-window';

/**
 * Client du seed : PrismaClient, PrismaService ou le client d'une transaction (re-seed de la démo en
 * une transaction, B6 #1066). Un PrismaClient est accepté tel quel.
 */
export type SeedDb = Prisma.TransactionClient;


/**
 * Seed du compte DÉMO vitrine (landing + formateurs) : source de vérité unique, utilisée par
 * l'endpoint admin, le cron quotidien (DemoSeedCron) et le script standalone.
 *
 * Objectif : un trader RÉALISTE, pas un gagnant parfait. Deux comptes prop firm en
 * USD, futures d'indices US uniquement (MES / MNQ / ES / NQ), jours ouvrés, frais réels qui
 * pèsent sur le net, ~40 % de journées rouges, une journée de revenge trading, des setups aux
 * résultats contrastés (dont un Scalping positif en brut mais NÉGATIF en net).
 *
 * - IDEMPOTENT : upsert du user + purge/recréation de SES données uniquement (scopé userId démo).
 * - Dates RELATIVES au moment du run (`now`) : après le cron de 03:20, la session du jour est
 *   aujourd'hui, le récap est hier ; rien n'est ré-ancré dans le passé. Les trades du jour sont
 *   placés AVANT `now` (jamais dans le futur, même quand le seed tourne à 03:20).
 * - Déterministe : PRNG seedé, puis recherche du premier tirage qui respecte les contraintes de
 *   crédibilité (`meetsTargets`) ; même `now` → mêmes données.
 */

export interface DemoSeedResult {
  email: string; trades: number; winRate: number; pnl: number;
  grossPnl: number; fees: number; redDays: number; tradingDays: number;
  sessions: number; recaps: number; debriefs: number; accounts: number;
  /** Comptes échoué et archivé (hors des chiffres et du capital des comptes actifs). */
  lostAccounts: number;
  /** Autopsie d'exemple du compte échoué (#669) : 1, ou 0 sans dernière séance. */
  incidents: number;
  /** Appareils push de la section Notifications (compte démo seulement, 0 ailleurs). */
  pushDevices: number;
  bySetup: DemoStats['bySetup']; byAccount: DemoStats['byAccount'];
}

/** Seed/refresh complet du compte démo. `prisma` = PrismaService, PrismaClient adapter ou transaction. */
export async function seedDemo(prisma: SeedDb, now: Date = new Date()): Promise<DemoSeedResult> {
  const dataset = buildDemoDataset(now);
  assertDemoCalendar(dataset.days); // aucune écriture si un trade tombe un week-end ou hors futures
  const password = await hashPassword(`demo-${Date.now()}-${Math.random()}`);

  const user = await prisma.user.upsert({
    where: { email: DEMO_EMAIL },
    update: { ...PROFILE },
    create: { email: DEMO_EMAIL, password, ...PROFILE },
  });
  const res = await seedTradingData(prisma, user, now, { brokerShowcase: true, dataset });
  // Appareils et heures silencieuses : compte démo seulement (adresses factices, jamais d'envoi).
  return { ...res, pushDevices: await seedDemoPush(prisma, user.id, now) };
}

export interface SeedTradingDataOptions {
  /** Fausse connexion Tradovate « Connecté » (vitrine du compte démo, lecture seule). Jamais sur un vrai compte. */
  brokerShowcase: boolean;
  /** Jeu de données déjà construit et vérifié par l'appelant. */
  dataset?: ReturnType<typeof buildDemoDataset>;
}

/**
 * Remplit un compte existant avec le jeu de données du compte démo : ses comptes de trading, ~6 semaines
 * de sessions et de trades, récaps quotidiens, débriefs hebdo, calendrier éco du jour.
 *
 * ⚠️ PURGE d'abord les trades, sessions, comptes, connexions broker, débriefs et récaps de CE user.
 * Réservé au compte démo et aux comptes de test (script `seed:user`, bases beta/locales uniquement).
 */
export async function seedTradingData(
  prisma: SeedDb,
  user: { id: string; email: string },
  now: Date = new Date(),
  opts: SeedTradingDataOptions = { brokerShowcase: false },
): Promise<DemoSeedResult> {
  const { days, stats } = opts.dataset ?? buildDemoDataset(now);
  if (!opts.dataset) assertDemoCalendar(days);

  // Purge scopée (trades d'abord, FK session ; comptes APRÈS trades et sessions : onDelete SetNull).
  await prisma.trade.deleteMany({ where: { userId: user.id } });
  await prisma.tradeSession.deleteMany({ where: { userId: user.id } });
  await prisma.brokerConnection.deleteMany({ where: { userId: user.id } });
  await prisma.tradingAccount.deleteMany({ where: { userId: user.id } });
  await prisma.weeklyDebrief.deleteMany({ where: { userId: user.id } });
  await prisma.dailyRecap.deleteMany({ where: { userId: user.id } });
  // Détecteurs coupés (#671) : propres au compte démo, recréés plus bas (les alertes partent avec les comptes).
  await prisma.behaviorDetectorMute.deleteMany({ where: { userId: user.id } });

  const accountIdByKey = new Map<AccountKey, string>();
  // Plans du catalogue (synchronisé au démarrage de l'API) : seed lancé sur une base pas encore
  // synchronisée → compte non relié, la marge retombe sur les champs manuels.
  const catalogPlans = new Set(
    (await prisma.propFirmPlan.findMany({
      where: { id: { in: DEMO_ACCOUNTS.map((a) => a.propFirmPlanId) }, active: true },
      select: { id: true },
    })).map((p) => p.id),
  );
  // Payout passé du compte funded (#1248) : plancher figé depuis le payout, cycle qui repart de là.
  const payoutDay = demoPayoutDay(days);
  for (const a of DEMO_ACCOUNTS) {
    const created = await prisma.tradingAccount.create({
      data: {
        userId: user.id, label: a.label, broker: a.broker, type: a.type,
        status: AccountStatus.ACTIVE, accountSize: a.accountSize,
        startingBalance: a.startingBalance, profitTarget: a.profitTarget,
        maxDrawdown: a.maxDrawdown, drawdownType: a.drawdownType, currency: 'USD',
        propFirmPlanId: catalogPlans.has(a.propFirmPlanId) ? a.propFirmPlanId : null,
        lastPayoutAt: a.key === DEMO_PAYOUT_ACCOUNT && payoutDay ? payoutDate(payoutDay) : null,
      },
    });
    accountIdByKey.set(a.key, created.id);
  }

  await seedDefaultSetups(prisma, user.id);
  const demoSetups = await prisma.setup.findMany({ where: { userId: user.id }, select: { id: true, title: true } });
  const setupIdByTitle = new Map(demoSetups.map((s) => [s.title, s.id]));
  const setupIdFor = (title: string): string => setupIdByTitle.get(title) ?? demoSetups[0].id;

  // Sessions (une par jour de trading) + trades rattachés.
  let reflectionToggle = 0;
  const sessionIdByDay = new Map<string, string>();
  for (const d of days) {
    if (!d.trades.length && !d.openTrade) continue;
    const isToday = d.kind === 'today';
    // Session du jour sans trade clôturé (coupure de 23:00, juste après minuit ; plus de session du jour le week-end, #977) : ouverte il y a 30 min, jamais
    // avant le début de la journée de trading en cours (sinon elle ne serait pas « active »).
    // `now` = celui du seed (et non l'heure réelle) : un seed daté reste cohérent avec lui-même.
    const first = d.trades[0]?.tradedAt ?? new Date(Math.max(tradingDayStart(now).getTime(), now.getTime() - 30 * 60_000) + 25 * 60_000);
    const last = d.trades[d.trades.length - 1]?.tradedAt ?? first;
    const dayStats = computeTradeStats(d.trades);
    // Drawdown max : règle unique @mtc/shared, comme les sessions réelles.
    const maxDd = maxDrawdownOfTrades(d.trades.map((t) => ({ closedAt: t.tradedAt, pnl: net(t), commission: 0 }))).maxDrawdown;
    const best = d.trades.length ? d.trades.reduce((a, b) => (net(b) > net(a) ? b : a)) : null;
    const green = dayStats.totalPnl >= 0;
    const reflection =
      d.kind === 'revenge' ? REFLECTION_REVENGE
        : d.kind === 'today' || d.kind === 'secondary' ? null
          : d.kind === 'yesterday' || reflectionToggle++ % 2 === 0
            ? (green ? REFLECTIONS_GREEN : REFLECTIONS_RED)[d.daysAgo % 3]
            : null;
    // Session du jour : jamais démarrée la veille, même si le seed tourne juste après minuit.
    const dayStart = new Date(first); dayStart.setHours(0, 0, 0, 0);
    const session = await prisma.tradeSession.create({
      data: {
        userId: user.id, accountId: accountIdByKey.get(d.account)!,
        startedAt: new Date(Math.max(dayStart.getTime(), first.getTime() - 25 * 60_000)),
        endedAt: isToday ? null : new Date(last.getTime() + 20 * 60_000),
        status: isToday ? SessionStatus.ACTIVE : SessionStatus.CLOSED,
        moodStart: d.moodStart, moodEnd: isToday ? null : d.moodEnd,
        planNote: PLANS[d.daysAgo % PLANS.length],
        reflectionNote: reflection,
        reflectionQuestion: "As-tu respecté ton plan de trading aujourd'hui ?",
        // Stats figées des sessions clôturées (le live du jour se calcule via getTodayTrades).
        ...(isToday ? {} : {
          totalPnl: dayStats.totalPnl, totalTrades: d.trades.length, winRate: dayStats.winRate,
          maxDrawdown: round2(maxDd), bestTradePnl: best ? round2(net(best)) : null, bestTradeAsset: best?.asset ?? null,
        }),
      },
    });
    sessionIdByDay.set(`${d.daysAgo}:${d.account}`, session.id);
    for (const t of d.trades) {
      await prisma.trade.create({
        data: {
          userId: user.id, accountId: accountIdByKey.get(t.account)!, sessionId: session.id,
          asset: t.asset, side: t.side, entry: t.entry, exit: t.exit,
          stopLoss: t.stopLoss, takeProfit: t.takeProfit, riskReward: t.riskReward,
          quantity: t.quantity, pnl: t.pnl, commission: t.commission, emotion: t.emotion,
          setupId: setupIdFor(t.setup), session: t.session, timeframe: t.timeframe,
          notes: t.notes, tags: ['DEMO'], tradedAt: t.tradedAt,
          executionScore: t.executionScore, executionGrade: t.executionGrade, executionMethod: t.executionMethod,
        },
      });
    }
    // Position encore ouverte (session du jour) : ni sortie ni P&L, « Trade en cours » de la vitrine.
    if (d.openTrade) {
      const t = d.openTrade;
      await prisma.trade.create({
        data: {
          userId: user.id, accountId: accountIdByKey.get(t.account)!, sessionId: session.id,
          asset: t.asset, side: t.side, entry: t.entry, exit: null,
          stopLoss: t.stopLoss, takeProfit: t.takeProfit, riskReward: t.riskReward,
          quantity: t.quantity, pnl: null, commission: null, emotion: t.emotion,
          setupId: setupIdFor(t.setup), session: t.session, timeframe: t.timeframe,
          notes: t.notes, tags: ['DEMO'], tradedAt: t.tradedAt,
        },
      });
    }
  }

  // Contrat de session (#667) : une infraction, un « ensuite » et une modification tracée, visibles au débrief de
  // séance quand SESSION_CONTRACT_ENABLED est allumé. Supprimé avec les séances (cascade) à chaque relance.
  const contractExample = sessionContractExample(days);
  const contractSessionId = contractExample ? sessionIdByDay.get(`${contractExample.daysAgo}:${contractExample.account}`) : undefined;
  if (contractExample && contractSessionId) {
    await prisma.sessionContract.create({
      data: { sessionId: contractSessionId, userId: user.id, ...contractExample.rules, edits: contractExample.edits as unknown as Prisma.InputJsonValue },
    });
  }

  // Bouclier annonces (#670) : le trade NQ d'exemple est déjà dans la journée Apex du vendredi
  // précédent (`injectNewsExample`, compté partout). Ici, l'alerte que le bouclier aurait levée.
  const newsExample = newsShieldExample(now);
  const exampleSeeded = days.some((d) => d.trades.some((t) => t.setup === 'News' && t.tradedAt.getTime() === newsExample.openedAt.getTime()));
  if (exampleSeeded) {
    const a = newsExample.alert;
    await prisma.behaviorAlert.create({
      data: {
        userId: user.id, accountId: accountIdByKey.get('apex')!, tradeDay: new Date(`${tradingDay(a.createdAt)}T00:00:00.000Z`),
        type: a.type, severity: a.severity, message: a.message, context: a.context, createdAt: a.createdAt,
      },
    });
  }

  // Stop éloigné (#672) : alerte E1 sur le dernier trade NQ perdant de l'Apex, invisible avant #671.
  const stopExample = stopWidenedExample(days);
  if (stopExample) {
    const a = stopExample.alert;
    await prisma.behaviorAlert.create({
      data: {
        userId: user.id, accountId: accountIdByKey.get('apex')!, tradeDay: new Date(`${tradingDay(a.createdAt)}T00:00:00.000Z`),
        type: a.type, severity: a.severity, message: a.message, context: a.context as Prisma.InputJsonValue, createdAt: a.createdAt,
      },
    });
  }

  // Alertes de comportement passées (#671) : ambre et rouge dans « Alertes de la semaine », un détecteur coupé
  // dans le Profil. Visibles quand BEHAVIOR_ALERTS_UI est allumé.
  for (const a of behaviorAlertsExample(days, now)) {
    await prisma.behaviorAlert.create({
      data: {
        userId: user.id, accountId: accountIdByKey.get('apex')!, tradeDay: new Date(`${tradingDay(a.createdAt)}T00:00:00.000Z`),
        type: a.type, severity: a.severity, message: a.message, context: a.context as Prisma.InputJsonValue, createdAt: a.createdAt,
      },
    });
  }
  await prisma.behaviorDetectorMute.create({ data: { userId: user.id, detector: DEMO_MUTED_DETECTOR } });

  // Compte perdu : un compte ÉCHOUÉ (dont l'Apex actif est la nouvelle tentative) et un ARCHIVÉ, avec
  // leurs trades d'avant la fenêtre. La démo montre ainsi la ligne « n comptes exclus
  // des chiffres » et l'interrupteur des statistiques, sans toucher au capital des comptes actifs.
  const lostIdByKey = new Map<string, string>();
  const lostPlans = new Set(
    (await prisma.propFirmPlan.findMany({
      where: { id: { in: LOST_DEMO_ACCOUNTS.map((a) => a.propFirmPlanId) }, active: true },
      select: { id: true },
    })).map((p) => p.id),
  );
  for (const a of LOST_DEMO_ACCOUNTS) {
    const created = await prisma.tradingAccount.create({
      data: {
        userId: user.id, label: a.label, broker: a.broker, type: a.type, status: a.status,
        accountSize: a.accountSize, startingBalance: a.startingBalance, profitTarget: a.profitTarget,
        maxDrawdown: a.maxDrawdown, drawdownType: a.drawdownType, currency: 'USD',
        propFirmPlanId: lostPlans.has(a.propFirmPlanId) ? a.propFirmPlanId : null,
      },
    });
    lostIdByKey.set(a.key, created.id);
  }
  const lostTrades = buildLostDemoTrades(now);
  for (const t of lostTrades) {
    await prisma.trade.create({
      data: {
        userId: user.id, accountId: lostIdByKey.get(t.account)!,
        asset: t.asset, side: t.side, entry: t.entry, exit: t.exit, quantity: t.quantity,
        pnl: t.pnl, commission: t.commission, setupId: setupIdFor(t.setup),
        session: t.session, timeframe: t.timeframe, tags: ['DEMO'], tradedAt: t.tradedAt,
      },
    });
  }

  // Autopsie d'exemple (#669) sur le compte échoué : séance de casse avec son alerte et ses paliers
  // de marge, échec confirmé depuis l'autopsie, analyse PRÉENREGISTRÉE (aucun appel IA, la page la
  // signale comme exemple). Supprimée avec le compte (cascade) et recréée à chaque seed.
  const incident = buildLostDemoIncident(lostTrades, tradingDay);
  const failedId = lostIdByKey.get('apexFailed');
  if (incident && failedId) {
    const tradeDate = new Date(`${incident.day}T00:00:00.000Z`);
    await prisma.behaviorAlert.createMany({
      data: [{
        userId: user.id, accountId: failedId, tradeDay: tradeDate, type: incident.alert.type, severity: 'high',
        message: incident.alert.message, createdAt: incident.alert.at,
      }],
    });
    await prisma.propRiskEvent.createMany({
      data: incident.propEvents.map((e) => ({
        userId: user.id, accountId: failedId, tradeDate, kind: 'drawdown', level: e.level,
        data: { remaining: e.remaining, limit: incident.snapshot.limit, breach: null }, createdAt: e.at,
      })),
    });
    await prisma.accountIncident.create({
      data: {
        userId: user.id, accountId: failedId, kind: 'drawdown', period: 'account', tradeDate, source: 'live',
        data: incident.snapshot, failedByIncidentAt: incident.aiGeneratedAt,
        // Texte d'exemple réservé au compte démo (la page le signale comme tel). Un compte de test
        // rempli par `seed:user` n'en a pas : son analyse suit le vrai parcours.
        ...(opts.brokerShowcase ? { aiAnalysis: DEMO_INCIDENT_ANALYSIS, aiGeneratedAt: incident.aiGeneratedAt } : {}),
      },
    });
  }

  // Journal de risque du compte Apex connecté (#373) : ce que le suivi en direct aurait relevé
  // (marges, alertes, tilt). Seul un compte synchronisé est suivi en direct, d'où la vitrine.
  const apex = DEMO_ACCOUNTS.find((x) => x.key === 'apex')!;
  const journal = opts.brokerShowcase
    ? buildDemoRiskJournal(days.flatMap((d) => d.trades).filter((t) => t.account === 'apex'), {
      startingBalance: apex.startingBalance, maxDrawdown: apex.maxDrawdown, dailyLossLimit: APEX_DAILY_LOSS_LIMIT,
    })
    : { days: [], events: [] };
  const sessionOf = (d: DemoDay) => (d.account === 'apex' && d.trades.length ? tradingDay(d.trades[0].tradedAt) : null);

  // Récaps quotidiens (J-1 → J-42) : chiffres NETS du jour, phrase selon le type de journée.
  let recaps = 0;
  for (const d of days) {
    // Compte au tirage séparé : son jour est déjà couvert par le récap du compte principal.
    if (d.kind === 'today' || d.kind === 'secondary' || !d.trades.length) continue;
    const s = computeTradeStats(d.trades);
    const gross = d.trades.reduce((a, t) => a + t.pnl, 0);
    // Journée avec alerte ou tilt : le récap Premium en parle d'abord (#374).
    const riskLine = dayRiskLine(journal.days.find((j) => j.day === sessionOf(d)), journal.events.filter((e) => e.day === sessionOf(d)));
    const line = riskLine ?? (d.kind === 'revenge' ? ONELINERS.revenge[0]
      : s.totalPnl < 0 ? ONELINERS.red[d.daysAgo % 2]
        : gross > 0 && s.totalPnl < 25 ? ONELINERS.fees[0]
          : ONELINERS.green[d.daysAgo % 2]);
    const emo = new Map<string, number>();
    for (const t of d.trades) { const e = t.emotion ?? d.moodStart; emo.set(e, (emo.get(e) ?? 0) + 1); }
    const dominant = [...emo.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const date = dayAt(now, d.daysAgo, 0, 0);
    await prisma.dailyRecap.create({
      data: { userId: user.id, date, tradesCount: d.trades.length, pnl: s.totalPnl, winRate: s.winRate, dominantEmotion: dominant, aiOneLiner: line },
    });
    recaps++;
  }

  // Débriefs hebdo : une semaine ISO TERMINÉE = un débrief, textes calculés sur ses trades.
  const thisWeek = isoWeek(now);
  const weeks = new Map<string, { week: number; year: number; days: DemoDay[] }>();
  for (const d of days) {
    const w = isoWeek(dayAt(now, d.daysAgo, 12, 0));
    if (w.week === thisWeek.week && w.year === thisWeek.year) continue;
    const k = `${w.year}-${w.week}`;
    if (!weeks.has(k)) weeks.set(k, { ...w, days: [] });
    weeks.get(k)!.days.push(d);
  }
  let debriefs = 0;
  const exampleWeek = isoWeek(newsExample.openedAt);
  for (const w of weeks.values()) {
    const inExampleWeek = exampleSeeded && w.week === exampleWeek.week && w.year === exampleWeek.year;
    const trades = w.days.flatMap((d) => d.trades);
    if (!trades.length) continue;
    const s = computeTradeStats(trades);
    const fees = trades.reduce((a, t) => a + t.commission, 0);
    const reds = w.days.filter((d) => d.trades.reduce((a, t) => a + net(t), 0) < 0).length;
    const { best, worst } = setupRanking(trades);
    const revenge = w.days.some((d) => d.kind === 'revenge');
    const summary =
      `Semaine ${s.totalPnl >= 0 ? 'positive' : 'négative'} : ${trades.length} trades, ${Math.round(s.winRate)} % de réussite nette, ` +
      `${usd(s.totalPnl)} net après ${usd(fees)} de frais. ${best[0]} reste ton meilleur setup (${usd(best[1])}), ` +
      `${worst[0]} te coûte ${usd(worst[1])}. ` +
      (revenge ? "La séance de revenge trading pèse lourd sur la semaine : c'est ta priorité n°1." : `${reds} journée(s) rouge(s), pertes globalement contrôlées.`);
    const strengths = [
      { badge: 'Force', text: `${best[0]} : ${usd(best[1])} net sur la semaine` },
      { badge: 'Force', text: 'Stops respectés sur la majorité des trades avec stop' },
    ];
    const weaknesses = [
      { badge: 'Attention', text: `${worst[0]} : ${usd(worst[1])} net, à réduire ou à supprimer` },
      revenge
        ? { badge: 'Discipline', text: 'Revenge trading : ré-entrées en moins de 2 minutes, taille doublée' }
        : { badge: 'Frais', text: `${usd(fees)} de frais : le scalping sur 5 contrats coûte plus qu'il ne rapporte` },
    ];
    const objectives = [
      { title: '15 minutes de pause après une perte', reason: 'Tes pires séquences commencent juste après une perte.' },
      { title: 'Réduire le scalping', reason: 'Positif en brut, négatif une fois les frais payés.' },
      { title: 'Stop systématique sur chaque trade', reason: 'Tes trades sans stop concentrent les pertes les plus lourdes.' },
    ];
    const emotionInsight = 'Tes trades en état FOCALISÉ ou CONFIANT ont le meilleur résultat net ; STRESSÉ ou FATIGUÉ, tu prends des entrées moyennes.';
    const weekSessions = new Set(w.days.map(sessionOf).filter(Boolean));
    const riskNote = weekRiskNote(
      journal.days.filter((j) => weekSessions.has(j.day)),
      journal.events.filter((e) => weekSessions.has(e.day)),
    );
    const accounts = DEMO_ACCOUNTS.map((a) => {
      const at = trades.filter((t) => t.account === a.key);
      const as = computeTradeStats(at);
      return {
        accountId: accountIdByKey.get(a.key)!, name: a.label, type: a.type, status: 'ACTIVE',
        stats: { totalTrades: at.length, winRate: as.winRate, totalPnl: as.totalPnl },
        rules: { startingBalance: a.startingBalance, profitTarget: a.profitTarget, maxDrawdown: a.maxDrawdown, drawdownType: a.drawdownType },
        summary: at.length
          ? `${at.length} trades, ${usd(as.totalPnl)} net sur ${a.label}.`
          : `Aucun trade sur ${a.label} cette semaine.`,
        strengths: at.length ? [strengths[0]] : [],
        weaknesses: at.length ? [weaknesses[0]] : [],
        objectives: objectives.slice(0, 2),
        propNote: [
          a.key === 'apex' ? riskNote : null,
          a.profitTarget
            ? `Objectif ${usd(a.profitTarget)} : estimation d'après les trades loggés, pas le calcul officiel de la firme.`
            : `Compte funded : marge de drawdown estimée d'après les trades loggés, pas le calcul officiel de la firme.`,
        ].filter(Boolean).join(' '),
      };
    });
    const monday = dayAt(now, Math.max(...w.days.map((d) => d.daysAgo)), 0, 0);
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const sunday = new Date(monday); sunday.setDate(monday.getDate() + 6); sunday.setHours(23, 59, 59, 0);
    await prisma.weeklyDebrief.create({
      data: {
        userId: user.id, weekNumber: w.week, year: w.year, startDate: monday, endDate: sunday,
        aiSummary: summary,
        insights: { overview: { summary }, accounts, summary, strengths, weaknesses, emotionInsight, objectives },
        objectives,
        stats: {
          winRate: s.winRate, totalPnl: s.totalPnl, totalTrades: trades.length,
          // Bouclier annonces (#670) : la semaine du vendredi de l'exemple montre la stat.
          ...(inExampleWeek
            ? { newsWindow: newsWindowStats(trades.map((t) => ({ ...t, accountId: accountIdByKey.get(t.account) ?? null })), newsExample.events, NEWS_SHIELD_DEFAULT_MINUTES) }
            : {}),
        } as Prisma.InputJsonValue,
      },
    });
    debriefs++;
  }

  // Calendrier éco du jour + 2 favoris épinglés (agenda pré-session + live).
  // `EcoEvent` est PARTAGÉ par tous les users : avec FMP branché (prod, dev), la démo lit le vrai
  // calendrier et épingle 2 de ses annonces. Les faux events n'existent que sans FMP (local,
  // tests) ; avant, ils étaient injectés chaque nuit dans le calendrier de tout le monde
  // (« CPI US » fantôme du lundi, « Balance courante » en double…).
  const today = now.toLocaleDateString('fr-CA', { timeZone: 'Europe/Paris' });
  const pinnedEcoEvents = process.env['FMP_API_KEY']
    ? await pickRealEcoPins(prisma, today)
    : await seedFakeEcoEvents(prisma, today);
  // Jour passé avec annonces publiées ET leur analyse IA (calendrier éco), sans FMP seulement :
  // jamais de fausse analyse sur une vraie annonce FMP (tables partagées avec les vrais users).
  if (!process.env['FMP_API_KEY']) await seedFakePastRelease(prisma, user.id, now);
  await prisma.user.update({
    where: { id: user.id },
    // Sans la date du jour, readUserPins jugeait la sélection expirée et la vidait aussitôt.
    data: { pinnedEcoEvents, pinnedEcoDate: today },
  });

  // Comptes prop firm « Connectés » à Tradovate (vitrine de la connexion broker) : aucun vrai token,
  // le compte démo ne peut ni synchroniser ni connecter (DemoReadOnlyGuard bloque les POST). TOUS
  // les comptes : quel que soit le compte de la séance, la session live montre le suivi prop firm
  // (il exige un compte connecté), et « Mes comptes » n'affiche plus de bouton « Connecter ».
  const apexId = accountIdByKey.get('apex')!;
  // Jamais sur un vrai compte : le cron de renouvellement tenterait ce faux jeton en boucle.
  if (opts.brokerShowcase) {
    const sessionNow = tradingDay(now);
    for (const a of DEMO_ACCOUNTS) {
      const accountId = accountIdByKey.get(a.key)!;
      const tv = { ...a.tradovateAccount, env: 'demo' };
      // Solde « lu chez le broker » : cohérent avec les trades seedés (aucun écart). Sans position
      // ouverte → equity = solde. Seul le compte « proche de sa limite » (#668) porte une position en
      // perte latente : equity = plancher statique + 18 % de la marge, le solde reste celui des trades.
      const balance = round2(a.startingBalance + stats.byAccount[a.key].netPnl);
      const openPnl = a.key === DEMO_NEAR_LIMIT.key ? nearLimitOpenPnl(a, balance) : 0;
      await prisma.brokerConnection.create({
        data: {
          userId: user.id, accountId, provider: BrokerProvider.TRADOVATE,
          status: BrokerConnectionStatus.CONNECTED, accessTokenEnc: 'demo:aucun-token',
          accessTokenExpiresAt: new Date(now.getTime() + 80 * 60 * 1000),
          externalAccountId: tv.id, externalAccountName: tv.name,
          externalEnv: tv.env, availableAccounts: [tv],
          lastSyncAt: new Date(now.getTime() - 2 * 60 * 60 * 1000),
          tradesImported: stats.byAccount[a.key].trades,
          brokerCashBalance: balance, brokerCashBalanceAt: new Date(now.getTime() - 4 * 60 * 1000),
          brokerNetLiq: round2(balance + openPnl), brokerOpenPnl: openPnl,
          brokerEquityAt: new Date(now.getTime() - 4 * 60 * 1000), brokerOpenPositions: openPnl ? 1 : 0,
        },
      });

      // Clôtures « officielles » : solde à la fin de chaque séance tradée, tiré des trades seedés
      // (même convention de séance que le calcul : 17:00 heure de Chicago). La séance en cours n'en
      // a pas, comme chez le broker. Supprimées avec le compte (cascade).
      const closeBySession = new Map<string, number>();
      let running = a.startingBalance;
      const trades = days.flatMap((d) => d.trades).filter((t) => t.account === a.key)
        .sort((x, y) => x.tradedAt.getTime() - y.tradedAt.getTime());
      for (const t of trades) {
        running += net(t);
        closeBySession.set(tradingDay(t.tradedAt), round2(running));
      }
      let previous = a.startingBalance;
      const closes = [...closeBySession].filter(([session]) => session < sessionNow).map(([session, close]) => {
        const row = { accountId, tradeDate: new Date(`${session}T00:00:00.000Z`), closingBalance: close, realizedPnl: round2(close - previous) };
        previous = close;
        return row;
      });
      if (closes.length) await prisma.brokerDailyClose.createMany({ data: closes });
    }
  }

  // Séances suivies en direct : supprimées avec le compte (cascade), recréées à chaque seed.
  if (journal.days.length) {
    await prisma.accountRiskDay.createMany({
      data: journal.days.map(({ day, ...r }) => ({ accountId: apexId, tradeDate: new Date(`${day}T00:00:00.000Z`), ...r })),
    });
  }
  if (journal.events.length) {
    await prisma.propRiskEvent.createMany({
      data: journal.events.map((e) => ({
        userId: user.id, accountId: apexId, tradeDate: new Date(`${e.day}T00:00:00.000Z`),
        kind: e.kind, level: e.level, data: e.data, createdAt: e.at,
      })),
    });
  }

  return {
    email: user.email, trades: stats.trades, winRate: Math.round(stats.winRateNet), pnl: stats.netPnl,
    grossPnl: stats.grossPnl, fees: stats.fees, redDays: stats.redDays, tradingDays: stats.tradingDays,
    sessions: days.filter((d) => d.trades.length).length, recaps, debriefs, accounts: DEMO_ACCOUNTS.length,
    lostAccounts: LOST_DEMO_ACCOUNTS.length,
    incidents: incident && failedId ? 1 : 0,
    pushDevices: 0,
    bySetup: stats.bySetup, byAccount: stats.byAccount,
  };
}

/** Épingles démo = les 2 annonces les plus fortes du vrai calendrier du jour (clé affichée `nom:devise`). */
async function pickRealEcoPins(prisma: SeedDb, today: string): Promise<string[]> {
  const rows = await prisma.ecoEvent.findMany({ where: { date: today }, orderBy: { time: 'asc' } });
  return rows
    .map((r) => ({
      r,
      impact: classifyEcoEvent({
        name: r.name, currency: r.currency, country: r.country,
        fmpImpact: r.impact === 'high' ? 'High' : 'Medium',
      }),
    }))
    .filter((x) => x.impact !== null)
    .sort((a, b) => Number(b.impact === 'high') - Number(a.impact === 'high'))
    .slice(0, 2)
    .map(({ r }) => `${r.nameFr ?? r.name}:${r.currency}`);
}

/** Sans FMP (local, tests) : un faux calendrier du jour, aux libellés FMP anglais, pour que la démo reste peuplée. */
async function seedFakeEcoEvents(prisma: SeedDb, today: string): Promise<string[]> {
  const ecoEvents = [
    { time: '01:30', name: 'Tokyo CPI YoY', nameFr: 'Inflation Tokyo', currency: 'JPY', country: 'JP', impact: 'medium', actual: 2.5, estimate: 2.4, previous: 2.6, unit: '%' },
    { time: '10:00', name: 'HCOB Manufacturing PMI', nameFr: 'PMI manufacturier', currency: 'EUR', country: 'EU', impact: 'medium', actual: 49.2, estimate: 49.0, previous: 48.8, unit: null },
    { time: '14:30', name: 'CPI YoY', nameFr: 'Inflation CPI (US)', currency: 'USD', country: 'US', impact: 'high', actual: 3.1, estimate: 3.2, previous: 3.4, unit: '%' },
    { time: '16:00', name: 'ECB President Lagarde Speech', nameFr: 'Discours de Lagarde (BCE)', currency: 'EUR', country: 'EU', impact: 'high', actual: null, estimate: null, previous: null, unit: null },
  ];
  for (const e of ecoEvents) {
    const data = {
      time: e.time, nameFr: e.nameFr, country: e.country, impact: e.impact,
      actual: e.actual, estimate: e.estimate, previous: e.previous, isReleased: e.actual !== null, unit: e.unit,
    };
    await prisma.ecoEvent.upsert({
      where: { date_name_currency_country: { date: today, name: e.name, currency: e.currency, country: e.country } },
      update: data,
      create: { date: today, name: e.name, currency: e.currency, ...data },
    });
  }
  return ['Inflation CPI (US):USD', 'Discours de Lagarde (BCE):EUR'];
}

/**
 * Sans FMP (local, tests) : le vendredi précédent, NFP et chômage US publiés à 14:30 avec leur
 * analyse déjà produite (`EcoReleaseAnalysis`, signature d'actifs du compte démo, format factuel
 * `{ interpretation, gap }`) : le calendrier d'un jour passé montre l'analyse, sans appel IA.
 */
async function seedFakePastRelease(prisma: SeedDb, userId: string, now: Date): Promise<void> {
  const friday = new Date(now);
  do friday.setDate(friday.getDate() - 1); while (friday.getDay() !== 5);
  const date = friday.toLocaleDateString('fr-CA', { timeZone: 'Europe/Paris' });
  const events = [
    { time: '14:30', name: 'Nonfarm Payrolls', nameFr: 'Créations d’emplois non agricoles (NFP)', impact: 'high', actual: 254, estimate: 180, previous: 223, unit: 'K' },
    { time: '14:30', name: 'Unemployment Rate', nameFr: 'Taux de chômage', impact: 'high', actual: 4.1, estimate: 4.2, previous: 4.2, unit: '%' },
    { time: '16:00', name: 'ISM Services PMI', nameFr: 'ISM des services', impact: 'high', actual: 54.9, estimate: 53.6, previous: 51.5, unit: null },
  ];
  for (const e of events) {
    const data = { time: e.time, nameFr: e.nameFr, country: 'US', impact: e.impact, actual: e.actual, estimate: e.estimate, previous: e.previous, isReleased: true, unit: e.unit };
    await prisma.ecoEvent.upsert({
      where: { date_name_currency_country: { date, name: e.name, currency: 'USD', country: 'US' } },
      update: data,
      create: { date, name: e.name, currency: 'USD', ...data },
    });
  }
  // Même signature d'actifs que l'API (`userTopAssets` : 5 actifs les plus tradés sur 100 trades).
  const recent = await prisma.trade.findMany({ where: { userId }, select: { asset: true }, take: 100, orderBy: { tradedAt: 'desc' } });
  const count = new Map<string, number>();
  recent.forEach((t) => count.set(t.asset, (count.get(t.asset) ?? 0) + 1));
  const assets = [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([a]) => a);
  const assetsKey = assetsSignature(assets);
  const analyses = fakePastReleaseAnalyses(events);
  for (const [eventName, analysis] of Object.entries(analyses)) {
    await prisma.ecoReleaseAnalysis.upsert({
      where: { date_eventName_assetsKey: { date, eventName, assetsKey } },
      update: { analysisJson: JSON.stringify(analysis) },
      create: { date, eventName, assetsKey, analysisJson: JSON.stringify(analysis) },
    });
  }
}

const FAKE_RELEASE_TEXTS: Record<string, string> = {
  'Nonfarm Payrolls': 'Créations d’emplois au-dessus de la prévision : 254K publiés pour 180K attendus (223K le mois précédent). Ce chiffre mesure les emplois créés hors agriculture aux États-Unis sur le mois.',
  'Unemployment Rate': 'Taux de chômage à 4,1 %, sous la prévision et le mois précédent (4,2 %). Il mesure la part de la population active sans emploi.',
  'ISM Services PMI': 'ISM des services à 54,9, au-dessus de la prévision (53,6) et du mois précédent (51,5). Au-dessus de 50, l’indice signale une activité des services en expansion.',
};

/**
 * Analyses du faux vendredi au format du produit (`{ interpretation, gap }`) : texte factuel, écart
 * calculé en code comme pour une vraie analyse, aucune direction de marché ni sentiment.
 */
export function fakePastReleaseAnalyses(
  events: { name: string; actual: number | null; estimate: number | null }[],
): Record<string, EcoResultAnalysis> {
  const out: Record<string, EcoResultAnalysis> = {};
  for (const e of events) {
    const interpretation = FAKE_RELEASE_TEXTS[e.name];
    if (interpretation) out[e.name] = { interpretation, gap: releaseGap(e.actual, e.estimate) };
  }
  return out;
}

// Réexports : API publique historique de ce module (cron, service, spec, script).
/**
 * Perte latente qui ramène un compte à plancher STATIQUE à `DEMO_NEAR_LIMIT.marginPct` de sa marge
 * (#668) : equity visée = départ − drawdown max + part de la marge. Jamais positive (pas de gain inventé).
 */
export function nearLimitOpenPnl(a: { startingBalance: number; maxDrawdown: number }, balance: number): number {
  const floor = a.startingBalance - a.maxDrawdown;
  const target = floor + a.maxDrawdown * DEMO_NEAR_LIMIT.marginPct;
  return Math.min(0, round2(target - balance));
}

export { DEMO_EMAIL, DEMO_WINDOW_DAYS } from './demo-data/config';
export { meetsTargets } from './demo-data/model';
export { assertDemoCalendar, buildDemoDataset } from './demo-data/generate';
export type { DemoDay, DemoStats, DemoTrade } from './demo-data/model';
