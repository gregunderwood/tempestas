import type { Locator, Page } from '@playwright/test';

export type Target = (page: Page) => Locator;

const DEFAULT_WAIT_MILLISECONDS = 30_000;

export type Step =
  | { verb: 'caption'; text: string }
  | { verb: 'click'; target: Target; isNavigating: boolean }
  | { verb: 'type'; target: Target; text: string }
  | { verb: 'choose'; field: string; option: string }
  | {
      verb: 'waitFor';
      target: Target;
      text: string;
      isTimelapse: boolean;
      timeoutMilliseconds: number;
    }
  | { verb: 'emphasis'; target: Target };

export interface Scene {
  title: string;
  description: string;
  steps: Step[];
}

export interface WaitOptions {
  timelapse?: boolean;
  timeoutMilliseconds?: number;
}

export function scene(
  title: string,
  description: string,
  steps: Step[],
): Scene {
  return { title, description, steps };
}

export function caption(text: string): Step {
  return { verb: 'caption', text };
}

export interface ClickOptions {
  navigates?: boolean;
}

// A click that navigates says so, since the router changes the URL a moment after the click.
export function click(target: Target, options: ClickOptions = {}): Step {
  return { verb: 'click', target, isNavigating: options.navigates ?? false };
}

export function type(target: Target, text: string): Step {
  return { verb: 'type', target, text };
}

// A select in the open dialog, found by its label, as the stack specs find it.
export function choose(field: string, option: string): Step {
  return { verb: 'choose', field, option };
}

export function waitFor(
  target: Target,
  text: string,
  options: WaitOptions = {},
): Step {
  return {
    verb: 'waitFor',
    target,
    text,
    isTimelapse: options.timelapse ?? false,
    timeoutMilliseconds:
      options.timeoutMilliseconds ?? DEFAULT_WAIT_MILLISECONDS,
  };
}

export function emphasis(target: Target): Step {
  return { verb: 'emphasis', target };
}
