import type { Page } from '@playwright/test';
import {
  chooseCaptionSpot,
  findSideWidth,
  listCaptionSpots,
  type CaptionPlacement,
  type CaptionSpot,
  type Size,
} from '@tempestas/showcase/caption-placement.mjs';
import type { Tempo } from '@tempestas/showcase/pacing.mjs';
import type { RecordedCaption } from '@tempestas/showcase/walkthrough-timeline.mjs';
import { findOpenDialog } from '../dialog';
import {
  describeCaptionBox,
  renderCaption,
  type Box,
  type Disposable,
} from './overlays';

interface CaptionMeasure {
  text: string;
  boxStyle: string;
  widthPixels: number | null;
}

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
  private readonly placements: CaptionPlacement[] = [];

  constructor(
    private readonly page: Page,
    private readonly tempo: Tempo,
    private readonly elapsedMilliseconds: () => number,
  ) {}

  listCaptions(): RecordedCaption[] {
    return this.recorded;
  }

  listPlacements(): CaptionPlacement[] {
    return this.placements;
  }

  // The subject is what the caption describes, already on screen, so the caption sits clear of it.
  async show(text: string, subjectBox: Box | null): Promise<void> {
    await this.hide();
    this.shown = {
      text,
      fromMilliseconds: this.elapsedMilliseconds(),
      toMilliseconds: 0,
    };
    this.spot = await this.findClearSpot(text, subjectBox ? [subjectBox] : []);
    this.placements.push({ text, captionBox: this.spot.box, subjectBox });
    await this.draw({ isEntering: true });
  }

  // Moves the caption off the target, and off any open dialog, if it is on them.
  async keepClearOf(target: Box): Promise<void> {
    if (!this.shown) return;
    const spot = await this.findClearSpot(this.shown.text, [target]);
    if (spot.name === this.spot?.name) return;
    this.spot = spot;
    await this.draw({ isEntering: false });
  }

  // Drawn again so it sits above an overlay added after it, such as the spotlight's shade.
  async raise(): Promise<void> {
    if (this.shown) await this.draw({ isEntering: false });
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

  // The new caption is drawn before the old one goes, so a redraw never leaves a gap.
  private async draw({ isEntering }: { isEntering: boolean }): Promise<void> {
    if (!this.shown || !this.spot) return;
    const previous = this.overlay;
    this.overlay = await this.page.screencast.showOverlay(
      renderCaption(
        this.shown.text,
        this.tempo.captionFontPixels,
        this.spot.box,
        isEntering,
      ),
    );
    await previous?.dispose();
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
    const dialog = findOpenDialog(this.page);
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
