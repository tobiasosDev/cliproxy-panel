/** One provider and its accounts: how much is left, until when, what to do. */

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { getTypeLabel, isRuntimeOnlyAuthFile } from '@/features/authFiles/constants';
import { AccountDetails } from '@/features/quota/components/AccountDetails';
import { PrivateValue } from '@/features/quota/components/PrivateValue';
import { ProviderIcon } from '@/features/quota/components/ProviderIcon';
import { formatPercent, stripCredentialExtension } from '@/features/quota/display';
import type { QuotaFileEntry } from '@/features/quota/logic';
import { usePrivacyRevealed } from '@/features/quota/privacy';
import type { QuotaCardState } from '@/features/quota/providers';
import type { ResolvedTheme } from '@/types';
import { getQuotaDisplayName } from '@/utils/quota/identity';
import type { AccountRow, AccountState, ProviderCard as ProviderCardModel } from '../accountCards';
import styles from './ProviderCard.module.scss';

export interface CardContext {
  quotaFor: (entry: QuotaFileEntry) => QuotaCardState | undefined;
  /** `today 23:55` or `Fri 07:19`. */
  time: (ms: number) => string;
  /** Accounts whose numbers are old, with the time they were read. */
  outdated: ReadonlyMap<string, number>;
  nowMs: number;
  canRefresh: boolean;
  resolvedTheme: ResolvedTheme;
  /** Accounts being switched on right now. */
  turningOn: ReadonlySet<string>;
  onRefresh: (entry: QuotaFileEntry) => void;
  onTurnOn: (row: AccountRow, name: string) => void;
}

/** What the time next to the bar means, for tooltips. */
const TIME_LABEL: Partial<Record<AccountState, string>> = {
  empty: 'quota_management.balance_full_at',
  paused: 'quota_management.balance_paused',
};

function RowAction({ row, name, context }: { row: AccountRow; name: string } & WithContext) {
  const { t } = useTranslation();
  if (row.state === 'signed_out') {
    return (
      <Link to="/oauth" className={styles.action}>
        {t('dashboard.sign_in_again')}
      </Link>
    );
  }
  if (row.state === 'off') {
    // The server switches these itself.
    if (isRuntimeOnlyAuthFile(row.entry.file)) return null;
    return (
      <button
        type="button"
        className={styles.action}
        disabled={context.turningOn.has(row.id)}
        onClick={() => context.onTurnOn(row, name)}
      >
        {t('dashboard.turn_on')}
      </button>
    );
  }
  const reading = context.quotaFor(row.entry)?.status === 'loading';
  return (
    <button
      type="button"
      className={styles.action}
      disabled={!context.canRefresh || reading}
      onClick={() => context.onRefresh(row.entry)}
    >
      {t(reading ? 'dashboard.reading' : 'dashboard.read_again')}
    </button>
  );
}

interface WithContext {
  context: CardContext;
}

function Row({ row, provider, context }: { row: AccountRow; provider: string } & WithContext) {
  const { t } = useTranslation();
  const revealed = usePrivacyRevealed();
  const [open, setOpen] = useState(false);
  const alias = `${provider} ${row.number}`;
  const identity = stripCredentialExtension(getQuotaDisplayName(row.entry.file));
  const name = revealed ? identity : alias;
  const state = t(`dashboard.state_${row.state}`);
  const head = (
    <span className={styles.line}>
      <span className={styles.name} title={name}>
        {name}
      </span>
      <span className={styles.state}>{state}</span>
    </span>
  );

  const showsBar =
    row.remaining !== null && row.balance && row.state !== 'signed_out' && row.state !== 'off';
  if (!showsBar) {
    return (
      <li className={styles.row} data-state={row.state}>
        {head}
        <span className={styles.line}>
          <RowAction row={row} name={name} context={context} />
          {!revealed && <PrivateValue value={identity} className={styles.identity} />}
        </span>
      </li>
    );
  }

  const percent = formatPercent(row.remaining!);
  const readAt = context.outdated.get(row.id);
  const time = row.atMs === null ? '' : context.time(row.atMs);
  return (
    <li className={styles.row} data-state={row.state}>
      <button
        type="button"
        className={styles.toggle}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {head}
        <span className={styles.meter}>
          <span className={styles.track} aria-hidden="true">
            <i style={{ width: `${Math.max(0, Math.min(100, row.remaining!))}%` }} />
          </span>
          <span className={styles.percent}>{percent}</span>
          <span
            className={styles.time}
            title={time && t(TIME_LABEL[row.state] ?? 'quota_management.balance_reset', { time })}
          >
            {time}
          </span>
        </span>
        {readAt !== undefined && (
          <span className={styles.outdated}>
            {t('dashboard.read_at', { time: context.time(readAt) })}
          </span>
        )}
      </button>
      {open && (
        <div className={styles.details}>
          <AccountDetails
            account={row.balance!.account}
            alias={alias}
            quota={context.quotaFor(row.entry)}
            nowMs={context.nowMs}
            canRefresh={context.canRefresh}
            onRefresh={context.onRefresh}
          />
        </div>
      )}
    </li>
  );
}

export function ProviderCard({ card, context }: { card: ProviderCardModel } & WithContext) {
  const { t } = useTranslation();
  const name = getTypeLabel(t, card.name);
  return (
    <section className={styles.card} aria-label={name}>
      <h2 className={styles.title}>
        <ProviderIcon provider={card.name} resolvedTheme={context.resolvedTheme} plain />
        {name}
      </h2>
      <ul>
        {card.rows.map((row) => (
          <Row key={row.id} row={row} provider={name} context={context} />
        ))}
      </ul>
    </section>
  );
}
