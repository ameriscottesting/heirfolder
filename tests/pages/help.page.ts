import type { Locator, Page } from '@playwright/test';

/** The "Getting started" checklist at the top of the owner's overview. */
export class GettingStartedPanel {
  readonly region: Locator;
  readonly progressText: Locator;
  readonly progressBar: Locator;
  readonly steps: Locator;
  readonly hideButton: Locator;

  constructor(readonly page: Page) {
    this.region = page.getByRole('region', { name: 'Getting started' });
    this.progressText = this.region.getByTestId('checklist-progress');
    this.progressBar = this.region.getByRole('progressbar', { name: 'Getting started progress' });
    this.steps = this.region.getByRole('list', { name: 'Getting started steps' }).getByRole('listitem');
    this.hideButton = this.region.getByRole('button', { name: 'Hide checklist' });
  }

  step(label: string): Locator {
    return this.steps.filter({ hasText: label });
  }

  /** A step still to do is a link to where you do it; a done step is plain text. */
  stepLink(label: string): Locator {
    return this.region.getByRole('link', { name: label, exact: true });
  }
}

/** An info icon ("More info") and its explanation, inside some part of the page. */
export class InfoTip {
  readonly button: Locator;
  readonly bubble: Locator;

  constructor(scope: Locator) {
    this.button = scope.getByRole('button', { name: 'More info' });
    this.bubble = scope.getByRole('tooltip');
  }

  /** The info icon next to a form field's label. */
  static forField(page: Page, fieldName: string): InfoTip {
    return new InfoTip(page.locator(`[data-field="${fieldName}"]`));
  }
}

/** The "nothing here yet" panel each list shows when it's empty. */
export function emptyState(page: Page, testId: string): Locator {
  return page.getByTestId(testId);
}
