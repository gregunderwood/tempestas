import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

@Component({
  selector: 'temp-stub-route-component',
  imports: [RouterOutlet],
  template: '<router-outlet />',
})
export class StubRouteComponent {}
