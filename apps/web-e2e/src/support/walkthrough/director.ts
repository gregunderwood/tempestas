import { expect, type Locator, type Page } from '@playwright/test';
import {
  chapterCardMilliseconds,
  dwellMilliseconds,
  emphasisHoldMilliseconds,
  glideMilliseconds,
  hoverMilliseconds,
  planTimelapse,
  planTyping,
  scrollMilliseconds,
  type Tempo,
} from '@tempestas/showcase/pacing.mjs';
import type {
  RecordedCaption,
  RecordedChapter,
  RecordedTimelapse,
} from '@tempestas/showcase/walkthrough-timeline.mjs';
import { findField, findOption } from '../dialog';
import {
  renderCaption,
  type CaptionEdge,
  renderCursor,
  renderSpotlight,
  type Box,
  type Point,
} from './overlays';
import type { Scene, Step } from './script';
import { scrollIntoViewSmoothly } from './smooth-scroll';

export interface LabelledTimelapse extends RecordedTimelapse {
  label: string;
}

export interface RecordedAction {
  verb: Step['verb'];
  startedAtMilliseconds: number;
  endedAtMilliseconds: number;
  plannedMilliseconds: Record<string, number>;
}

export interface RecordedScene {
  title: string;
  fromMilliseconds: number;
  toMilliseconds: number;
}

export interface Timeline {
  chapters: RecordedChapter[];
  captions: RecordedCaption[];
  timelapses: LabelledTimelapse[];
  actions: RecordedAction[];
  scenes: RecordedScene[];
  endMilliseconds: number;
}

interface Disposable {
  dispose(): Promise<void>;
}

type Planned = Record<string, number>;
type StepOf<Verb extends Step['verb']> = Extract<Step, { verb: Verb }>;
type StepPlayers = {
  [Verb in Step['verb']]: (step: StepOf<Verb>) => Promise<Planned>;
};

const SETTLE_CHECK_MILLISECONDS = 50;
const SETTLE_AT_MOST_MILLISECONDS = 2000;
const STARTING_CURSOR_POINT: Point = { x: 640, y: 420 };
const KEEP_CLEAR_OF_CAPTION_PIXELS = 140;

function pause(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function distanceBetween(from: Point, to: Point): number {
  return Math.hypot(to.x - from.x, to.y - from.y);
}

function centreOf(box: Box): Point {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

// Plays a walkthrough's scenes on the page at reading pace, noting when each thing happens for the finished video.
export class Director {
  private readonly timeline: Timeline = {
    chapters: [],
    captions: [],
    timelapses: [],
    actions: [],
    scenes: [],
    endMilliseconds: 0,
  };
  private cursorPoint = STARTING_CURSOR_POINT;
  private cursorOverlay: Disposable | null = null;
  private captionOverlay: Disposable | null = null;
  private shownCaption: RecordedCaption | null = null;
  private captionEdge: CaptionEdge = 'bottom';
  private readonly players: StepPlayers = {
    caption: (step) => this.playCaption(step),
    click: (step) => this.pointAndClick(step.target(this.page)),
    type: (step) => this.playType(step),
    choose: (step) => this.playChoose(step),
    waitFor: (step) => this.playWaitFor(step),
    emphasis: (step) => this.playEmphasis(step),
  };

  constructor(
    private readonly page: Page,
    private readonly tempo: Tempo,
    private readonly elapsedMilliseconds: () => number,
  ) {}

  async play(scenes: Scene[]): Promise<Timeline> {
    for (const scene of scenes) await this.playScene(scene);
    this.timeline.endMilliseconds = this.elapsedMilliseconds();
    return this.timeline;
  }

  private async playScene(scene: Scene): Promise<void> {
    const fromMilliseconds = this.elapsedMilliseconds();
    await this.showChapter(scene);
    for (const step of scene.steps) await this.playStep(step);
    await this.hideCaption();
    this.timeline.scenes.push({
      title: scene.title,
      fromMilliseconds,
      toMilliseconds: this.elapsedMilliseconds(),
    });
  }

  private async showChapter(scene: Scene): Promise<void> {
    this.timeline.chapters.push({
      title: scene.title,
      description: scene.description,
      atMilliseconds: this.elapsedMilliseconds(),
    });
    await this.page.screencast.showChapter(scene.title, {
      description: scene.description,
      duration: chapterCardMilliseconds(this.tempo),
    });
  }

  private async playStep(step: Step): Promise<void> {
    const startedAtMilliseconds = this.elapsedMilliseconds();
    // Each verb's player takes that verb's step, which the lookup cannot prove to the compiler.
    const player = this.players[step.verb] as (step: Step) => Promise<Planned>;
    const plannedMilliseconds = await player(step);
    this.timeline.actions.push({
      verb: step.verb,
      startedAtMilliseconds,
      endedAtMilliseconds: this.elapsedMilliseconds(),
      plannedMilliseconds,
    });
  }

  private async playCaption(step: StepOf<'caption'>): Promise<Planned> {
    await this.showCaption(step.text);
    await this.waitForPageToSettle();
    const dwell = dwellMilliseconds(step.text, this.tempo);
    await pause(dwell);
    return { dwell };
  }

  private async playType(step: StepOf<'type'>): Promise<Planned> {
    const field = step.target(this.page);
    const planned = await this.pointAndClick(field);
    const typing = planTyping(step.text, this.tempo);
    await field.fill('');
    if (typing.method === 'paste') {
      await field.fill(step.text);
      return planned;
    }
    for (const [index, character] of [...step.text].entries()) {
      await this.page.keyboard.type(character);
      await pause(typing.keystrokeDelays[index]);
    }
    const typingMilliseconds = typing.keystrokeDelays.reduce(
      (total, delay) => total + delay,
      0,
    );
    return { ...planned, typing: typingMilliseconds };
  }

  private async playChoose(step: StepOf<'choose'>): Promise<Planned> {
    const openSelect = await this.pointAndClick(
      findField(this.page, step.field).locator('mat-select'),
    );
    const pickOption = await this.pointAndClick(
      findOption(this.page, step.option),
    );
    return {
      glide: openSelect['glide'] + pickOption['glide'],
      hover: openSelect['hover'] + pickOption['hover'],
    };
  }

  private async playWaitFor(step: StepOf<'waitFor'>): Promise<Planned> {
    if (step.isTimelapse) await this.hideCaption();
    const fromMilliseconds = this.elapsedMilliseconds();
    await expect(step.target(this.page)).toContainText(step.text, {
      timeout: step.timeoutMilliseconds,
    });
    const toMilliseconds = this.elapsedMilliseconds();
    const timelapse = step.isTimelapse
      ? planTimelapse(toMilliseconds - fromMilliseconds)
      : null;
    if (timelapse) {
      this.timeline.timelapses.push({
        fromMilliseconds,
        toMilliseconds,
        speed: timelapse.speed,
        label: timelapse.label,
      });
    }
    return { realWait: toMilliseconds - fromMilliseconds };
  }

  private async playEmphasis(step: StepOf<'emphasis'>): Promise<Planned> {
    const box = await this.bringIntoView(step.target(this.page));
    await this.keepCaptionClearOf(box);
    await this.waitForPageToSettle();
    const spotlight = await this.page.screencast.showOverlay(
      renderSpotlight(box),
    );
    await this.raiseCaption();
    const hold = emphasisHoldMilliseconds(this.tempo);
    await pause(hold);
    await spotlight.dispose();
    return { hold };
  }

  private async pointAndClick(target: Locator): Promise<Planned> {
    const box = await this.bringIntoView(target);
    await this.keepCaptionClearOf(box);
    const to = centreOf(box);
    const glide = glideMilliseconds(
      distanceBetween(this.cursorPoint, to),
      this.tempo,
    );
    const hover = hoverMilliseconds(this.tempo);
    await this.cursorOverlay?.dispose();
    this.cursorOverlay = await this.page.screencast.showOverlay(
      renderCursor({
        from: this.cursorPoint,
        to,
        glideMilliseconds: glide,
        hoverMilliseconds: hover,
      }),
    );
    this.cursorPoint = to;
    await pause(glide + hover);
    await target.click();
    return { glide, hover };
  }

  private async bringIntoView(target: Locator): Promise<Box> {
    await target.waitFor({ state: 'visible' });
    const hasScrolled = await target.evaluate(scrollIntoViewSmoothly, {
      milliseconds: scrollMilliseconds(this.tempo),
      bottomClearancePixels: KEEP_CLEAR_OF_CAPTION_PIXELS,
    });
    if (hasScrolled) await this.waitForPageToSettle();
    const box = await target.boundingBox();
    if (!box) throw new Error('the walkthrough target has no box on the page');
    return box;
  }

  private async showCaption(text: string): Promise<void> {
    await this.hideCaption();
    this.captionOverlay = await this.page.screencast.showOverlay(
      renderCaption(text, this.tempo.captionFontPixels, this.captionEdge),
    );
    this.shownCaption = {
      text,
      fromMilliseconds: this.elapsedMilliseconds(),
      toMilliseconds: 0,
    };
  }

  // A target the caption would cover, such as a dialog's buttons, moves the caption to the top.
  private async keepCaptionClearOf(box: Box): Promise<void> {
    const viewportHeight = this.page.viewportSize()?.height ?? 0;
    const isUnderCaption =
      box.y + box.height > viewportHeight - KEEP_CLEAR_OF_CAPTION_PIXELS;
    const edge: CaptionEdge = isUnderCaption ? 'top' : 'bottom';
    if (edge === this.captionEdge) return;
    this.captionEdge = edge;
    await this.raiseCaption();
  }

  // Shown again so it sits above the spotlight's shade, or on its new edge.
  private async raiseCaption(): Promise<void> {
    if (!this.shownCaption) return;
    await this.captionOverlay?.dispose();
    this.captionOverlay = await this.page.screencast.showOverlay(
      renderCaption(
        this.shownCaption.text,
        this.tempo.captionFontPixels,
        this.captionEdge,
      ),
    );
  }

  private async hideCaption(): Promise<void> {
    if (!this.shownCaption) return;
    await this.captionOverlay?.dispose();
    this.captionOverlay = null;
    this.timeline.captions.push({
      ...this.shownCaption,
      toMilliseconds: this.elapsedMilliseconds(),
    });
    this.shownCaption = null;
  }

  // Settled once no finite animation is running; spinners run forever, so they do not count.
  private async waitForPageToSettle(): Promise<void> {
    const giveUpAt = this.elapsedMilliseconds() + SETTLE_AT_MOST_MILLISECONDS;
    while (this.elapsedMilliseconds() < giveUpAt) {
      const isMoving = await this.page.evaluate(() =>
        document
          .getAnimations()
          .some(
            (animation) =>
              animation.playState === 'running' &&
              animation.effect?.getComputedTiming().endTime !== Infinity,
          ),
      );
      if (!isMoving) return;
      await pause(SETTLE_CHECK_MILLISECONDS);
    }
  }
}
