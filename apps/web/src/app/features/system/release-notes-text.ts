import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { parseReleaseNotes, type NotesInline } from './release-notes';

/** GitHub's markdown notes as formatted text, built from parsed blocks, never from the notes as HTML. */
@Component({
  selector: 'temp-release-notes-text',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ng-template #inlineRuns let-inlines>
      @for (inline of inlines; track $index) {
        @switch (inline.kind) {
          @case ('strong') {
            <strong>{{ inline.text }}</strong>
          }
          @case ('emphasis') {
            <em>{{ inline.text }}</em>
          }
          @case ('code') {
            <code>{{ inline.text }}</code>
          }
          @case ('link') {
            <a [href]="linkAddress(inline)" target="_blank" rel="noopener">{{
              inline.text
            }}</a>
          }
          @default {
            <span>{{ inline.text }}</span>
          }
        }
      }
    </ng-template>
    @for (block of blocks(); track $index) {
      @switch (block.kind) {
        @case ('heading') {
          <h4 class="notes__heading">
            <ng-container
              *ngTemplateOutlet="
                inlineRuns;
                context: { $implicit: block.inlines }
              "
            />
          </h4>
        }
        @case ('list') {
          <ul class="notes__list">
            @for (item of block.items; track $index) {
              <li>
                <ng-container
                  *ngTemplateOutlet="inlineRuns; context: { $implicit: item }"
                />
              </li>
            }
          </ul>
        }
        @case ('code') {
          <pre class="notes__code"><code>{{ block.text }}</code></pre>
        }
        @case ('paragraph') {
          <p class="notes__paragraph">
            <ng-container
              *ngTemplateOutlet="
                inlineRuns;
                context: { $implicit: block.inlines }
              "
            />
          </p>
        }
      }
    }
  `,
  styles: `
    :host {
      display: block;
      overflow-wrap: anywhere;
    }
    .notes__heading {
      margin: 0.5rem 0 0.25rem;
      font-size: 0.95rem;
    }
    .notes__list {
      margin: 0 0 0.5rem;
      padding-left: 1.25rem;
    }
    .notes__code {
      margin: 0 0 0.5rem;
      padding: 0.5rem;
      overflow-x: auto;
      font-size: 0.8rem;
      background: var(--mat-sys-surface-container-high);
      border-radius: 0.25rem;
    }
    .notes__paragraph {
      margin: 0 0 0.5rem;
    }
  `,
  imports: [NgTemplateOutlet],
})
export class ReleaseNotesText {
  readonly notes = input.required<string>();
  protected readonly blocks = computed(() => parseReleaseNotes(this.notes()));

  protected linkAddress(inline: NotesInline): string | null {
    return inline.kind === 'link' ? inline.address : null;
  }
}
