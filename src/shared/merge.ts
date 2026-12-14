import type { VaultData } from './types.js';

/**
 * Merging two copies of one vault, record by record: this device's and the one in Google Drive,
 * after both were changed since they last matched.
 *
 * With the copy they last matched (the "base", from Drive's revision history), each record is
 * compared three ways:
 *
 *   this device | Drive     | result
 *   = base      | = base    | unchanged
 *   changed     | = base    | this device's version (an edit, an addition or a deletion)
 *   = base      | changed   | Drive's version
 *   same change on both     | that version
 *   different changes       | a conflict: the owner picks one version of that record
 *
 * Settings and exchange rates are each treated as one record. Without a base (Drive no longer has
 * that revision), nothing can be known to be deleted: a record on only one side is kept, and a
 * record that differs is a conflict.
 *
 * After merging, links to records that are gone (say, an asset linked to a contact the other
 * device deleted) are removed, so the vault stays consistent.
 */

export type MergeSide = 'device' | 'drive';
export type MergeKind = 'asset' | 'contact' | 'document' | 'step' | 'settings' | 'rates';

/** One difference shown to the owner: a field and its value on each side ("" when absent). */
export interface FieldDifference {
  field: string;
  device: string;
  drive: string;
}

export interface MergeConflict {
  /** Stable key for the owner's choice, e.g. "assets:3f2…" or "settings". */
  key: string;
  kind: MergeKind;
  /** What the record is called (on either side). */
  label: string;
  /** Deleted on that side. */
  deletedOn: MergeSide | null;
  differences: FieldDifference[];
}

export interface MergePlan {
  /** The merged vault, with this device's version wherever there's a conflict. */
  merged: VaultData;
  conflicts: MergeConflict[];
  /** How many records came from each side (added, changed or deleted there). */
  fromDevice: number;
  fromDrive: number;
  /** Links removed because what they pointed to is gone. */
  linksRemoved: number;
  /** Whether a base was available (three-way) or not (two-way). */
  threeWay: boolean;
}

type Item = { id: string } & Record<string, unknown>;
const COLLECTIONS = [
  { key: 'assets', kind: 'asset', label: (x: Item) => String(x.name ?? '') },
  { key: 'contacts', kind: 'contact', label: (x: Item) => String(x.name ?? '') },
  { key: 'documents', kind: 'document', label: (x: Item) => String(x.title ?? '') },
  { key: 'guideSteps', kind: 'step', label: (x: Item) => String(x.title ?? '') },
] as const;

/** Deep equality for JSON values (key order doesn't matter). */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((v, i) => same(v, bb[i]));
  }
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

const show = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v));

function differences(device: Record<string, unknown> | null, drive: Record<string, unknown> | null): FieldDifference[] {
  const fields = [...new Set([...Object.keys(device ?? {}), ...Object.keys(drive ?? {})])].filter((f) => f !== 'id');
  return fields
    .filter((f) => !same(device?.[f], drive?.[f]))
    .map((f) => ({ field: f, device: show(device?.[f]), drive: show(drive?.[f]) }));
}

type Outcome<T> = { value: T | null; from: MergeSide | null } | { conflict: true };

/** The three-way rule for one record. null means "not there". */
function decide<T>(base: T | null | undefined, device: T | null, drive: T | null, threeWay: boolean): Outcome<T> {
  if (same(device, drive)) return { value: device, from: null };
  if (threeWay) {
    if (same(device, base ?? null)) return { value: drive, from: 'drive' };
    if (same(drive, base ?? null)) return { value: device, from: 'device' };
    return { conflict: true };
  }
  // Two-way: a record on one side only is kept; one that differs is a conflict.
  if (device === null) return { value: drive, from: 'drive' };
  if (drive === null) return { value: device, from: 'device' };
  return { conflict: true };
}

export function mergeVaults(base: VaultData | null, device: VaultData, drive: VaultData): MergePlan {
  const threeWay = base !== null;
  const merged = structuredClone(device);
  const conflicts: MergeConflict[] = [];
  let fromDevice = 0;
  let fromDrive = 0;
  const count = (from: MergeSide | null) => {
    if (from === 'device') fromDevice++;
    if (from === 'drive') fromDrive++;
  };

  for (const single of ['settings', 'rates'] as const) {
    const outcome = decide<unknown>(base?.[single], device[single], drive[single], threeWay);
    if ('conflict' in outcome) {
      conflicts.push({
        key: single,
        kind: single,
        label: single === 'settings' ? 'Preferences' : 'Exchange rates',
        deletedOn: null,
        differences: differences(device[single] as unknown as Record<string, unknown>, drive[single] as unknown as Record<string, unknown>),
      });
    } else {
      (merged as unknown as Record<string, unknown>)[single] = structuredClone(outcome.value);
      count(outcome.from);
    }
  }

  for (const { key, kind, label } of COLLECTIONS) {
    const byId = (list: unknown[] | undefined) => new Map((list as Item[] | undefined ?? []).map((x) => [x.id, x]));
    const b = byId(base?.[key]);
    const d = byId(device[key]);
    const r = byId(drive[key]);
    // This device's order, then records only Drive has, in Drive's order.
    const ids = [...d.keys(), ...[...r.keys()].filter((id) => !d.has(id))];
    const out: Item[] = [];
    for (const id of ids) {
      const dv = d.get(id) ?? null;
      const rv = r.get(id) ?? null;
      const outcome = decide<Item>(b.get(id), dv, rv, threeWay);
      if ('conflict' in outcome) {
        conflicts.push({
          key: `${key}:${id}`,
          kind,
          label: label((dv ?? rv)!),
          deletedOn: dv === null ? 'device' : rv === null ? 'drive' : null,
          differences: differences(dv, rv),
        });
        // This device's version until the owner chooses.
        if (dv) out.push(structuredClone(dv));
      } else {
        count(outcome.from);
        if (outcome.value) out.push(structuredClone(outcome.value));
      }
    }
    (merged as unknown as Record<string, Item[]>)[key] = out;
  }

  return { merged, conflicts, fromDevice, fromDrive, linksRemoved: 0, threeWay };
}

/**
 * Apply the owner's choices to a plan's conflicts, then tidy links. Every conflict needs a choice.
 * Returns the vault to save, and how many links were removed.
 */
export function applyChoices(plan: MergePlan, device: VaultData, drive: VaultData, choices: Record<string, MergeSide>): { data: VaultData; linksRemoved: number } {
  const missing = plan.conflicts.filter((c) => choices[c.key] !== 'device' && choices[c.key] !== 'drive');
  if (missing.length) throw new Error(`Choose a version for: ${missing.map((c) => c.label).join(', ')}`);
  const data = structuredClone(plan.merged);
  for (const conflict of plan.conflicts) {
    if (choices[conflict.key] !== 'drive') continue;
    if (conflict.kind === 'settings' || conflict.kind === 'rates') {
      (data as unknown as Record<string, unknown>)[conflict.key] = structuredClone(drive[conflict.key as 'settings' | 'rates']);
      continue;
    }
    const [key, id] = conflict.key.split(/:(.*)/s) as [(typeof COLLECTIONS)[number]['key'], string];
    const list = data[key] as unknown as Item[];
    const fromDrive = (drive[key] as unknown as Item[]).find((x) => x.id === id) ?? null;
    const at = list.findIndex((x) => x.id === id);
    if (fromDrive && at >= 0) list[at] = structuredClone(fromDrive);
    else if (fromDrive) list.push(structuredClone(fromDrive));
    else if (at >= 0) list.splice(at, 1);
  }
  return { data, linksRemoved: tidyLinks(data) };
}

/** Remove links to records that no longer exist. Returns how many were removed. */
export function tidyLinks(data: VaultData): number {
  let removed = 0;
  const contacts = new Set(data.contacts.map((c) => c.id));
  const documents = new Set(data.documents.map((d) => d.id));
  const assets = new Set(data.assets.map((a) => a.id));
  for (const asset of data.assets) {
    const c = asset.contactIds.filter((id) => contacts.has(id));
    const d = asset.documentIds.filter((id) => documents.has(id));
    removed += asset.contactIds.length - c.length + asset.documentIds.length - d.length;
    asset.contactIds = c;
    asset.documentIds = d;
    if (asset.securedAgainstId && !assets.has(asset.securedAgainstId)) {
      asset.securedAgainstId = null;
      removed++;
    }
  }
  for (const step of data.guideSteps) {
    if (step.contactId && !contacts.has(step.contactId)) {
      step.contactId = null;
      removed++;
    }
  }
  return removed;
}
