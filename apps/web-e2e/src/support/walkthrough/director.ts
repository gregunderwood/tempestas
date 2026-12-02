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
import type { CaptionPlacement } from '@tempestas/showcase/caption-placement.mjs';
import type {
  RecordedCaption,
  RecordedChapter,
  RecordedTimelapse,
} from '@tempestas/showcase/walkthrough-timeline.mjs';
import { findField, findOpenDialog, findOption } from '../dialog';
import { findCaptionBandPixels } from '@tempestas/showcase/caption-placement.mjs';
import { CaptionStage } from './caption-stage';
import {
  renderCursor,
  renderSpotlight,
  type Box,
  type Disposable,
  type Point,
} from './overlays';
import type { Scene, Step, Target } from './script';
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
  captionPlacements: CaptionPlacement[];
  timelapses: LabelledTimelapse[];
  actions: RecordedAction[];
  scenes: RecordedScene[];
  endMilliseconds: number;
}

interface View {
  url: string;
  hasDialog: boolean;
}

type Planned = Record<string, number>;
type StepOf<Verb extends Step['verb']> = Extract<Step, { verb: Verb }>;
type StepWithTarget = Extract<Step, { target: Target }>;
type StepPlayers = {
  [Verb in Step['verb']]: (
    step: StepOf<Verb>,
    nextStep: Step | undefined,
  ) => Promise<Planned>;
};

const SETTLE_CHECK_MILLISECONDS = 50;
const SETTLE_AT_MOST_MILLISECONDS = 2000;
const STARTING_CURSOR_POINT: Point = { x: 640, y: 420 };
// The app's header stays put over the top of the scrolling page.
const PAGE_HEADER_PIXELS = 80;
// Far enough from a spotlit result that the cursor's arrow does not sit on it.
const CURSOR_REST_OFFSET_PIXELS = 48;
const VIEWPORT_EDGE_PIXELS = 24;

function pause(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function distanceBetween(from: Point, to: Point): number {
  return Math.hypot(to.x - from.x, to.y - from.y);
}

function centreOf(box: Box): Point {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

function isInside(point: Point, box: Box): boolean {
  return (
    point.x >= box.x &&
    point.x <= box.x + box.width &&
    point.y >= box.y &&
    point.y <= box.y + box.height
  );
}

function hasTarget(step: Step | undefined): step is StepWithTarget {
  return step !== undefined && 'target' in step;
}

function hasViewChanged(before: View, after: View): boolean {
  return after.url !== before.url || after.hasDialog !== before.hasDialog;
}

// Plays a walkthrough's scenes on the page at reading pace, noting when each thing happens for the finished video.
export class Director {
  private readonly timeline: Timeline = {
    chapters: [],
    captions: [],
    captionPlacements: [],
    timelapses: [],
    actions: [],
    scenes: [],
    endMilliseconds: 0,
  };
  private cursorPoint = STARTING_CURSOR_POINT;
  private cursorOverlay: Disposable | null = null;
  private readonly caption: CaptionStage;
  private readonly players: StepPlayers = {
    caption: (step, nextStep) => this.playCaption(step, nextStep),
    click: (step) =>
      this.pointAndClick(step.target(this.page), {
        isNavigating: step.isNavigating,
      }),
    type: (step) => this.playType(step),
    choose: (step) => this.playChoose(step),
    waitFor: (step) => this.playWaitFor(step),
    emphasis: (step) => this.playEmphasis(step),
  };

  constructor(
    private readonly page: Page,
    private readonly tempo: Tempo,
    private readonly elapsedMilliseconds: () => number,
  ) {
    this.caption = new CaptionStage(page, tempo, elapsedMilliseconds);
  }

  async play(scenes: Scene[]): Promise<Timeline> {
    for (const scene of scenes) await this.playScene(scene);
    this.timeline.endMilliseconds = this.elapsedMilliseconds();
    this.timeline.captions = this.caption.listCaptions();
    this.timeline.captionPlacements = this.caption.listPlacements();
    return this.timeline;
  }

  private async playScene(scene: Scene): Promise<void> {
    const fromMilliseconds = this.elapsedMilliseconds();
    await this.showChapter(scene);
    for (const [index, step] of scene.steps.entries()) {
      await this.playStep(step, scene.steps[index + 1]);
    }
    await this.caption.hide();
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

  private async playStep(
    step: Step,
    nextStep: Step | undefined,
  ): Promise<void> {
    const startedAtMilliseconds = this.elapsedMilliseconds();
    // Each verb's player takes that verb's step, which the lookup cannot prove to the compiler.
    const player = this.players[step.verb] as (
      step: Step,
      nextStep: Step | undefined,
    ) => Promise<Planned>;
    const plannedMilliseconds = await player(step, nextStep);
    this.timeline.actions.push({
      verb: step.verb,
      startedAtMilliseconds,
      endedAtMilliseconds: this.elapsedMilliseconds(),
      plannedMilliseconds,
    });
  }

  private async playCaption(
    step: StepOf<'caption'>,
    nextStep: Step | undefined,
  ): Promise<Planned> {
    await this.waitForPageToSettle();
    const subjectBox = await this.bringSubjectIntoView(nextStep);
    await this.caption.show(step.text, subjectBox);
    const dwell = dwellMilliseconds(step.text, this.tempo);
    await pause(dwell);
    return { dwell };
  }

  // A caption describes the step after it, so that step's target is on screen while it is read.
  private async bringSubjectIntoView(
    nextStep: Step | undefined,
  ): Promise<Box | null> {
    if (!hasTarget(nextStep)) return null;
    const subject = nextStep.target(this.page);
    const isOnPage = await subject.isVisible();
    return isOnPage ? this.bringIntoView(subject) : null;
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

  // The wait is watched where it happens, and a time-lapse's badge says what the caption would.
  private async playWaitFor(step: StepOf<'waitFor'>): Promise<Planned> {
    const box = await this.bringIntoView(step.target(this.page));
    const fromMilliseconds = this.elapsedMilliseconds();
    await this.caption.keepClearOf(box);
    if (step.isTimelapse) await this.caption.hide();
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
    await this.caption.keepClearOf(box);
    await this.waitForPageToSettle();
    const glide = await this.moveCursorOutOf(box);
    const spotlight = await this.page.screencast.showOverlay(
      renderSpotlight(box),
    );
    await this.caption.raise();
    const hold = emphasisHoldMilliseconds(this.tempo);
    await pause(hold);
    await spotlight.dispose();
    return { glide, hold };
  }

  private async pointAndClick(
    target: Locator,
    { isNavigating }: { isNavigating: boolean } = { isNavigating: false },
  ): Promise<Planned> {
    const box = await this.bringIntoView(target);
    await this.caption.keepClearOf(box);
    const hover = hoverMilliseconds(this.tempo);
    const glide = await this.moveCursor(centreOf(box), {
      hoverMilliseconds: hover,
      isClicking: true,
    });
    await pause(hover);
    const viewBefore = await this.readView();
    await target.click();
    if (isNavigating) await this.waitForUrlToChange(viewBefore.url);
    await this.hideCaptionIfViewChanged(viewBefore);
    return { glide, hover };
  }

  // Glides the cursor and waits for it to arrive, giving back how long the glide took.
  private async moveCursor(
    to: Point,
    {
      hoverMilliseconds,
      isClicking,
    }: { hoverMilliseconds: number; isClicking: boolean },
  ): Promise<number> {
    const glide = glideMilliseconds(
      distanceBetween(this.cursorPoint, to),
      this.tempo,
    );
    const previousCursor = this.cursorOverlay;
    this.cursorOverlay = await this.page.screencast.showOverlay(
      renderCursor({
        from: this.cursorPoint,
        to,
        glideMilliseconds: glide,
        hoverMilliseconds,
        isClicking,
      }),
    );
    await previousCursor?.dispose();
    this.cursorPoint = to;
    await pause(glide);
    return glide;
  }

  private async moveCursorOutOf(box: Box): Promise<number> {
    if (!isInside(this.cursorPoint, box)) return 0;
    return this.moveCursor(this.findRestingPointBeside(box), {
      hoverMilliseconds: 0,
      isClicking: false,
    });
  }

  // Below and to the right of the box, or above it when the box reaches the bottom of the screen.
  private findRestingPointBeside(box: Box): Point {
    const viewport = this.page.viewportSize() ?? { width: 0, height: 0 };
    const below = box.y + box.height + CURSOR_REST_OFFSET_PIXELS;
    const hasRoomBelow = below < viewport.height - VIEWPORT_EDGE_PIXELS;
    return {
      x: Math.min(
        box.x + box.width + CURSOR_REST_OFFSET_PIXELS,
        viewport.width - VIEWPORT_EDGE_PIXELS,
      ),
      y: hasRoomBelow ? below : box.y - CURSOR_REST_OFFSET_PIXELS,
    };
  }

  private async readView(): Promise<View> {
    return {
      url: this.page.url(),
      hasDialog: await findOpenDialog(this.page).isVisible(),
    };
  }

  private async waitForUrlToChange(urlBefore: string): Promise<void> {
    await this.page.waitForURL((url) => url.href !== urlBefore);
  }

  // A caption describes what was on screen, so it goes when a click moves to another page or closes a dialog.
  private async hideCaptionIfViewChanged(viewBefore: View): Promise<void> {
    await this.waitForPageToSettle();
    if (hasViewChanged(viewBefore, await this.readView())) {
      await this.caption.hide();
    }
  }

  private async bringIntoView(target: Locator): Promise<Box> {
    await target.waitFor({ state: 'visible' });
    const hasScrolled = await target.evaluate(scrollIntoViewSmoothly, {
      milliseconds: scrollMilliseconds(this.tempo),
      topClearancePixels: PAGE_HEADER_PIXELS,
      bottomClearancePixels: findCaptionBandPixels(
        this.tempo.captionFontPixels,
      ),
    });
    if (hasScrolled) await this.waitForPageToSettle();
    const box = await target.boundingBox();
    if (!box) throw new Error('the walkthrough target has no box on the page');
    return box;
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
