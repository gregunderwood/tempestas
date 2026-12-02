import type { Page } from '@playwright/test';
import {
  chooseCaptionSpot,
  findSideWidth,
  listCaptionSpots,
  type CaptionSpot,
  type Size,
} from '@tempestas/showcase/caption-placement.mjs';
import type { Tempo } from '@tempestas/showcase/pacing.mjs';
import type { RecordedCaption } from '@tempestas/showcase/walkthrough-timeline.mjs';
import { describeCaptionBox, renderCaption, type Box } from './overlays';

interface Disposable {
  dispose(): Promise<void>;
}

interface CaptionMeasure {
  text: string;
  boxStyle: string;
  widthPixels: number | null;
}

const OPEN_DIALOG = 'mat-dialog-container';

// Runs inside the page, so it cannot use anything from outside its own body.
function measureCaption({ text, boxStyle, widthPixels }: CaptionMeasure): Size {
  const probe = document.createElement('div');
  probe.textContent = text;
  probe.style.cssText = `${boxStyle}; position: fixed; left: 0; top: 0; visibility: hidden;`;
  if (widthPixels !== null) {
    probe.style.width = `${widthPixels}px`;
    probe.style.maxWidth = `${widthPixels}px`;
  }
  document.body.append(probe);
  const { width, height } = probe.getBoundingClientRect();
  probe.remove();
  return { width: Math.ceil(width), height: Math.ceil(height) };
}

// The lower-third caption: where it sits, what it covers, and when it was on screen.
export class CaptionStage {
  private overlay: Disposable | null = null;
  private shown: RecordedCaption | null = null;
  private spot: CaptionSpot | null = null;
  private readonly recorded: RecordedCaption[] = [];

  constructor(
    private readonly page: Page,
    private readonly tempo: Tempo,
    private readonly elapsedMilliseconds: () => number,
  ) {}

  captions(): RecordedCaption[] {
    return this.recorded;
  }

  async show(text: string): Promise<void> {
    await this.hide();
    this.shown = {
      text,
      fromMilliseconds: this.elapsedMilliseconds(),
      toMilliseconds: 0,
    };
    this.spot = await this.findClearSpot(text, []);
    await this.draw();
  }

  // Moves the caption off the target, and off any open dialog, if it is on them.
  async keepClearOf(target: Box): Promise<void> {
    if (!this.shown) return;
    const spot = await this.findClearSpot(this.shown.text, [target]);
    if (spot.name === this.spot?.name) return;
    this.spot = spot;
    await this.draw();
  }

  // Drawn again so it sits above an overlay added after it, such as the spotlight's shade.
  async raise(): Promise<void> {
    if (this.shown) await this.draw();
  }

  async hide(): Promise<void> {
    if (!this.shown) return;
    await this.overlay?.dispose();
    this.overlay = null;
    this.recorded.push({
      ...this.shown,
      toMilliseconds: this.elapsedMilliseconds(),
    });
    this.shown = null;
  }

  private async draw(): Promise<void> {
    if (!this.shown || !this.spot) return;
    await this.overlay?.dispose();
    this.overlay = await this.page.screencast.showOverlay(
      renderCaption(
        this.shown.text,
        this.tempo.captionFontPixels,
        this.spot.box,
      ),
    );
  }

  private async findClearSpot(
    text: string,
    targets: Box[],
  ): Promise<CaptionSpot> {
    const viewport = this.page.viewportSize() ?? { width: 0, height: 0 };
    const dialogBox = await this.findOpenDialogBox();
    const sideWidth = findSideWidth(viewport, dialogBox);
    const wideSize = await this.measure(text, null);
    const sideSize =
      sideWidth === null ? null : await this.measure(text, sideWidth);
    const spots = listCaptionSpots(viewport, wideSize, sideSize, dialogBox);
    const obstacles = dialogBox ? [...targets, dialogBox] : targets;
    return chooseCaptionSpot(spots, obstacles);
  }

  private async findOpenDialogBox(): Promise<Box | null> {
    const dialog = this.page.locator(OPEN_DIALOG).last();
    const isOpen = await dialog.isVisible();
    return isOpen ? dialog.boundingBox() : null;
  }

  private measure(text: string, widthPixels: number | null): Promise<Size> {
    return this.page.evaluate(measureCaption, {
      text,
      boxStyle: describeCaptionBox(this.tempo.captionFontPixels),
      widthPixels,
    });
  }
}
