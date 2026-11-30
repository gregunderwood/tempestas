import {
  ApplicationConfig,
  provideBrowserGlobalErrorListeners,
  provideZoneChangeDetection,
} from '@angular/core';
import {
  TitleStrategy,
  provideRouter,
  withComponentInputBinding,
} from '@angular/router';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { provideAnimationsAsync } from '@angular/platform-browser/animations/async';
import { appRoutes } from './app.routes';
import { apiErrorInterceptor } from './core/api-error.interceptor';
import { SiteTitleStrategy } from './core/site-title-strategy';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideZoneChangeDetection({ eventCoalescing: true }),
    provideRouter(appRoutes, withComponentInputBinding()),
    { provide: TitleStrategy, useClass: SiteTitleStrategy },
    // Registered globally, because an error path a component must wire up is one it will forget.
    provideHttpClient(withInterceptors([apiErrorInterceptor])),
    provideAnimationsAsync(),
  ],
};
