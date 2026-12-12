import type { VaultData } from './types.js';

/**
 * The getting-started checklist on the owner's overview: the few things that make
 * a vault useful to a family. Each step is worked out from the vault itself, so it
 * ticks itself off as soon as the owner has done it, however they did it.
 */

export type ChecklistStepId = 'asset' | 'how-to-claim' | 'contact' | 'document' | 'guide-step';

export interface ChecklistStep {
  id: ChecklistStepId;
  label: string;
  /** Why it matters, in a sentence. */
  why: string;
  /** Where to go to do it. */
  href: string;
  done: boolean;
}

export interface Checklist {
  steps: ChecklistStep[];
  doneCount: number;
  complete: boolean;
}

export function gettingStarted(vault: VaultData): Checklist {
  const active = vault.assets.filter((a) => a.status === 'active');
  const withoutInstructions = active.find((a) => !a.howToClaim.trim());
  const steps: ChecklistStep[] = [
    {
      id: 'asset',
      label: 'Add your first asset or debt',
      why: 'A bank account, pension, property or loan. You can also import them from a spreadsheet.',
      href: '#/assets/new',
      done: vault.assets.length > 0,
    },
    {
      id: 'how-to-claim',
      label: 'Tell your family how to claim something',
      why: 'Who to call and what they will ask for. This is what the family guide shows for each item.',
      // Straight to the first item that still needs instructions, if there is one.
      href: withoutInstructions ? `#/assets/${withoutInstructions.id}/edit` : '#/assets',
      done: active.some((a) => a.howToClaim.trim() !== ''),
    },
    {
      id: 'contact',
      label: 'Add someone your family should call',
      why: 'A lawyer, accountant, bank or friend who knows your affairs.',
      href: '#/contacts/new',
      done: vault.contacts.length > 0,
    },
    {
      id: 'document',
      label: 'Note where an important paper is kept',
      why: 'Your will, deeds or policies: where the originals are, not the papers themselves.',
      href: '#/documents/new',
      done: vault.documents.length > 0,
    },
    {
      id: 'guide-step',
      label: 'Write the first step of the family guide',
      why: 'What your family should do first, before anything else.',
      href: '#/guide/new',
      done: vault.guideSteps.length > 0,
    },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  return { steps, doneCount, complete: doneCount === steps.length };
}
