#!/usr/bin/env node
/**
 * backfill-base-currency.js
 * ---------------------------------------------------------------------------
 * Read-only by default. Fills `exchange_rate` + `base_currency_amount` for
 * ledger entries that are missing the base-currency snapshot (the same logic
 * as MarketService.backfillBaseCurrency in the NestJS backend).
 *
 * Usage (PowerShell):
 *   $env:DATABASE_URL="postgresql://USER:PASS@HOST:5432/DB"
 *   node scripts/backfill-base-currency.js            # dry-run, writes nothing
 *   node scripts/backfill-base-currency.js --apply    # actually writes
 *
 * Optional:
 *   --market <uuid>   only process one market
 *   --limit <n>       cap preview rows printed (default 20)
 *   --ssl / --no-ssl  force TLS on/off (auto: on for non-local hosts)
 *
 * Safety:
 *   - Only rows with base_currency_amount IS NULL are touched.
 *   - Existing non-null snapshots are never overwritten.
 *   - If a currency has no exchange rate at all, its row is skipped untouched.
 * ---------------------------------------------------------------------------
 */

const path = require('path');
const fs = require('fs');

// Load backend .env if present (for local runs), but never override real env vars.
try {
  const dotenv = require('dotenv');
  const envPath = path.resolve(__dirname, '..', '.env');
  if (fs.existsSync(envPath)) dotenv.config({ path: envPath });
} catch (_) {
  /* dotenv is optional */
}

const { Client } = require('pg');

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const marketArgIdx = args.indexOf('--market');
const MARKET_FILTER = marketArgIdx >= 0 ? args[marketArgIdx + 1] : null;
const limitIdx = args.indexOf('--limit');
const PREVIEW_LIMIT = limitIdx >= 0 ? Math.max(1, Number(args[limitIdx + 1]) || 20) : 20;
const FORCE_SSL = args.includes('--ssl');
const FORCE_NO_SSL = args.includes('--no-ssl');

const rawUrl = (process.env.DATABASE_URL || '').trim();
if (!rawUrl) {
  console.error('ERROR: DATABASE_URL is not set.');
  console.error('Set it (PowerShell): $env:DATABASE_URL="postgresql://..."');
  process.exit(1);
}

let host = '';
try {
  host = new URL(rawUrl).hostname;
} catch (_) {
  /* ignore */
}
const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
const useSsl = FORCE_SSL || (!FORCE_NO_SSL && !isLocal);
const ssl = useSsl ? { rejectUnauthorized: false } : undefined;

const client = new Client({ connectionString: rawUrl, ssl, connectionTimeoutMillis: 15000 });

function money(n) {
  return Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
}

async function main() {
  await client.connect();
  console.log(`Connected to ${host || '(unknown host)'} — mode: ${APPLY ? 'APPLY (will write)' : 'DRY-RUN (read-only)'}\n`);

  // 1) Resolve every missing snapshot with the same rule as resolveRateToBase():
  //    latest rate with effective_date <= entry_date, else earliest rate ever.
  const params = [];
  let marketClause = '';
  if (MARKET_FILTER) {
    params.push(MARKET_FILTER);
    marketClause = `AND le.market_id = $${params.length}::uuid`;
  }

  const { rows } = await client.query(
    `
    SELECT
      le.id,
      le.market_id,
      m.name              AS market_name,
      m.base_currency_id,
      le.currency_id,
      c.code              AS currency_code,
      le.amount,
      le.entry_date,
      CASE
        WHEN le.currency_id = m.base_currency_id THEN 1::numeric
        ELSE COALESCE(
          (
            SELECT er.rate_to_base
            FROM exchange_rates er
            WHERE er.market_id = le.market_id
              AND er.currency_id = le.currency_id
              AND er.effective_date <= le.entry_date
            ORDER BY er.effective_date DESC
            LIMIT 1
          ),
          (
            SELECT er.rate_to_base
            FROM exchange_rates er
            WHERE er.market_id = le.market_id
              AND er.currency_id = le.currency_id
            ORDER BY er.effective_date ASC
            LIMIT 1
          )
        )
      END AS resolved_rate
    FROM ledger_entries le
    JOIN markets m ON m.id = le.market_id
    JOIN "Currency" c ON c.id = le.currency_id
    WHERE le.base_currency_amount IS NULL
      ${marketClause}
    ORDER BY m.name, c.code, le.entry_date
    `,
    params
  );

  const total = rows.length;
  console.log(`Rows missing base-currency snapshot: ${total}`);
  if (total === 0) {
    console.log('Nothing to do. ✅');
    return;
  }

  const perMarket = new Map();
  for (const r of rows) {
    if (!perMarket.has(r.market_id)) perMarket.set(r.market_id, []);
    perMarket.get(r.market_id).push(r);
  }

  const resolvable = [];
  const skipped = [];

  for (const [marketId, list] of perMarket) {
    const marketName = list[0].market_name;
    const baseId = list[0].base_currency_id;
    console.log(`\n=== Market: ${marketName} (${marketId}) ===`);
    if (!baseId) {
      console.log('  ⚠ Market has NO base currency set → all rows here are skipped.');
      skipped.push(...list.map((r) => ({ ...r, reason: 'market has no base currency' })));
      continue;
    }

    const byCurrency = new Map();
    for (const r of list) {
      if (!byCurrency.has(r.currency_code)) byCurrency.set(r.currency_code, []);
      byCurrency.get(r.currency_code).push(r);
    }

    for (const [code, entries] of byCurrency) {
      const withRate = entries.filter((e) => e.resolved_rate !== null && e.resolved_rate !== undefined);
      const withoutRate = entries.filter((e) => e.resolved_rate === null || e.resolved_rate === undefined);

      if (withRate.length) {
        const rates = [...new Set(withRate.map((e) => String(e.resolved_rate)))];
        console.log(
          `  ${code.padEnd(5)} → ${String(withRate.length).padStart(3)} row(s) resolvable` +
            `  (rate${rates.length > 1 ? 's' : ''}: ${rates.slice(0, 5).join(', ')}${rates.length > 5 ? ', …' : ''})` +
            (withoutRate.length ? `  | ${withoutRate.length} no-rate` : '')
        );
      }
      if (withoutRate.length) {
        console.log(`  ${code.padEnd(5)} ✗ ${withoutRate.length} row(s) SKIPPED — no exchange rate exists for this currency`);
      }

      resolvable.push(...withRate);
      skipped.push(...withoutRate.map((e) => ({ ...e, reason: 'no exchange rate for currency' })));
    }
  }

  // 2) Preview
  console.log(`\n--- Preview (first ${Math.min(PREVIEW_LIMIT, resolvable.length)} resolvable row(s)) ---`);
  for (const r of resolvable.slice(0, PREVIEW_LIMIT)) {
    const base = Number(r.amount) * Number(r.resolved_rate);
    console.log(
      `  ${r.currency_code} ${money(r.amount)} × ${r.resolved_rate} = ${money(base)}` +
        `  (entry ${new Date(r.entry_date).toISOString().slice(0, 10)})`
    );
  }
  if (resolvable.length > PREVIEW_LIMIT) console.log(`  … and ${resolvable.length - PREVIEW_LIMIT} more`);

  // 3) Skipped details
  if (skipped.length) {
    console.log(`\n--- Skipped ${skipped.length} row(s) (will NOT be modified) ---`);
    for (const s of skipped.slice(0, PREVIEW_LIMIT)) {
      console.log(
        `  ✗ ${s.currency_code} ${money(s.amount)}  entry ${new Date(s.entry_date).toISOString().slice(0, 10)}  — ${s.reason}`
      );
    }
    if (skipped.length > PREVIEW_LIMIT) console.log(`  … and ${skipped.length - PREVIEW_LIMIT} more`);
  }

  console.log(
    `\nSUMMARY: ${total} missing | ${resolvable.length} can be filled | ${skipped.length} skipped`
  );

  if (!APPLY) {
    console.log('\nDRY-RUN only — no data was written. Re-run with --apply to write these values.');
    return;
  }

  // 4) Apply inside one transaction. Guard stays base_currency_amount IS NULL.
  if (resolvable.length === 0) {
    console.log('\nNothing resolvable — no writes performed.');
    return;
  }

  console.log(`\nApplying ${resolvable.length} update(s) in a transaction…`);
  await client.query('BEGIN');
  try {
    let updated = 0;
    for (const r of resolvable) {
      const res = await client.query(
        `UPDATE ledger_entries
            SET exchange_rate = $2::numeric,
                base_currency_amount = ROUND(amount * $2::numeric, 4)
          WHERE id = $1::uuid
            AND base_currency_amount IS NULL`,
        [r.id, String(r.resolved_rate)]
      );
      updated += res.rowCount;
    }
    await client.query('COMMIT');
    console.log(`✅ Updated ${updated} ledger entr${updated === 1 ? 'y' : 'ies'} (skipped ${skipped.length}).`);

    const remaining = await client.query(
      `SELECT count(*)::int AS c FROM ledger_entries WHERE base_currency_amount IS NULL ${MARKET_FILTER ? 'AND market_id = $1::uuid' : ''}`,
      MARKET_FILTER ? [MARKET_FILTER] : []
    );
    console.log(`Remaining rows still missing base amount: ${remaining.rows[0].c}`);
    if (skipped.length) {
      console.log('Those remaining rows are skipped because their currency has no exchange rate. Set a rate for those currencies, then re-run --apply.');
    }
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  }
}

main()
  .catch((e) => {
    console.error('\nFAILED:', e.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await client.end().catch(() => {});
  });
