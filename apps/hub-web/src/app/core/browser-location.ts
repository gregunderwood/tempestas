import { Injectable } from '@angular/core';

/** Full-page navigation, behind a seam so a spec can see where the page went. */
@Injectable({ providedIn: 'root' })
export class BrowserLocation {
  assign(address: string): void {
    window.location.assign(address);
  }

  replace(address: string): void {
    window.location.replace(address);
  }
}
