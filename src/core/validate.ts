/**
 * Semantic validation — rules the schema alone cannot express (cross-field and cross-record).
 * Returns human-readable problems; an empty list means valid.
 */
import { Value } from '@sinclair/typebox/value';
import { AdrSchema, ROLES, STATUSES, type Adr } from './schema.ts';
import { daysBetween, isDate } from './dates.ts';
import { scoreOf } from './scoring.ts';

/** Ids above `id`, nearest first. Stops at a missing parent or a repeat, so a bad file cannot loop forever. */
export const ancestors = (id: string, ledger: readonly Pick<Adr, 'id' | 'parent'>[]): string[] => {
  const out: string[] = [];
  for (let p = ledger.find((a) => a.id === id)?.parent ?? null; p !== null && !out.includes(p); p = ledger.find((a) => a.id === p)?.parent ?? null) out.push(p);
  return out;
};

/**
 * @param adr        the record to check
 * @param ledger     every other record it must be unique against
 * @param originalId the id this record had before editing (null for a new record), so it does not clash with itself
 */
export const validateAdr = (adr: Adr, ledger: readonly Adr[], originalId: string | null): string[] => validateAdrFields(adr, ledger, originalId).map((p) => p.message);

/** A problem and, when one field causes it, that field's edit-form id (f-title, cn-<criterion id>, sn-<solution id>, …). */
export interface Problem {
  readonly message: string;
  readonly field: string | null;
}

/** Same checks as validateAdr, keeping which form field each problem belongs to. */
export const validateAdrFields = (adr: Adr, ledger: readonly Adr[], originalId: string | null): Problem[] => {
  const P: Problem[] = [];
  const E = { push: (message: string, field: string | null = null) => void P.push({ message, field }) };
  if (!/^\S+$/.test(adr.id)) E.push('ID must be one word, like ADR-0001.', 'f-id');
  else if (ledger.some((a) => a.id === adr.id && a.id !== originalId)) E.push(`${adr.id} is already used by another record.`, 'f-id');
  if (adr.title === '') E.push('Title is required.', 'f-title');
  if (!(STATUSES as readonly string[]).includes(adr.status)) E.push(`Status "${adr.status}" must be one of ${STATUSES.join(', ')}.`, 'f-status');

  /* Only a title is required; everything else is checked when it is filled in. */
  const dateOk = isDate(adr.date);
  if (adr.date !== '' && !dateOk) E.push('Decision date must be a valid YYYY-MM-DD date, or empty.', 'f-date');
  if (adr.revisit !== null) {
    if (!isDate(adr.revisit)) E.push('Revisit date must be a valid YYYY-MM-DD date, or empty.', 'f-revisit');
    else if (dateOk && daysBetween(adr.date, adr.revisit) <= 0) E.push('Revisit date must be after the decision date.', 'f-revisit');
  }

  adr.people.forEach((p, i) => {
    if (p.name === '') E.push(`Person ${i + 1} needs a name.`);
    if (!(ROLES as readonly string[]).includes(p.role)) E.push(`Person ${i + 1} has unknown role "${p.role}".`);
  });
  const critNames = new Set<string>();
  const critIds = new Set<string>();
  adr.criteria.forEach((c, i) => {
    const label = c.name === '' ? `Criterion ${i + 1}` : `"${c.name}"`;
    if (c.name === '') E.push(`Criterion ${i + 1} needs a name.`, `cn-${c.id}`);
    else if (critNames.has(c.name.toLowerCase())) E.push(`Criterion "${c.name}" appears twice.`, `cn-${c.id}`);
    critNames.add(c.name.toLowerCase());
    if (critIds.has(c.id)) E.push(`Criterion id "${c.id}" appears twice.`);
    critIds.add(c.id);
    if (!(Number.isInteger(c.weight) && c.weight >= 1 && c.weight <= 5)) E.push(`${label} needs a weight from 1 to 5.`, `cn-${c.id}`);
  });

  const solNames = new Set<string>();
  const solIds = new Set<string>();
  adr.solutions.forEach((s, i) => {
    if (s.name === '') E.push(`Solution ${i + 1} needs a name.`, `sn-${s.id}`);
    else if (solNames.has(s.name.toLowerCase())) E.push(`Solution "${s.name}" appears twice.`, `sn-${s.id}`);
    solNames.add(s.name.toLowerCase());
    if (solIds.has(s.id)) E.push(`Solution id "${s.id}" appears twice.`);
    solIds.add(s.id);
    for (const c of adr.criteria) {
      const v = scoreOf(s, c.id);
      if (v !== null && !(Number.isInteger(v) && v >= 1 && v <= 5)) E.push(`Score for "${s.name}" on "${c.name}" must be 1–5.`, `sn-${s.id}`);
    }
    for (const key of Object.keys(s.scores)) {
      if (!critIds.has(key)) E.push(`Solution "${s.name}" has a score for unknown criterion "${key}".`);
    }
  });

  if (adr.parent !== null) {
    if (adr.parent === adr.id) E.push('A record cannot be its own parent.', 'f-parent');
    else if (!ledger.some((a) => a.id === adr.parent)) E.push(`Parent ${adr.parent} is not a record in this file.`, 'f-parent');
    else if (ancestors(adr.parent, ledger).some((x) => x === adr.id || x === originalId)) E.push(`Parent ${adr.parent} is already under ${adr.id}, which would make a loop.`, 'f-parent');
  }

  if (adr.decision !== null && !solIds.has(adr.decision)) E.push('The chosen solution does not exist.', 'f-decision');

  if (P.length === 0 && !Value.Check(AdrSchema, adr)) {
    const first = Value.Errors(AdrSchema, adr).First();
    E.push(`Record does not match the schema at ${first?.path ?? '?'}: ${first?.message ?? 'unknown error'}.`);
  }
  return P;
};

/** Validates every record in a file. Problems are prefixed with the record id. */
export const validateLedger = (ledger: readonly Adr[]): string[] =>
  ledger.flatMap((adr, i) => {
    const others = ledger.filter((_, j) => j !== i);
    return validateAdr(adr, others, null).map((e) => `${adr.id}: ${e}`);
  });
