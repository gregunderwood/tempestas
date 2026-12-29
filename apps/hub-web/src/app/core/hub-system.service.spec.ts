import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HubAuthService } from './hub-auth.service';
import { HubSystemService } from './hub-system.service';

const SIGNED_OUT = { status: 401, statusText: 'Unauthorized' };

describe('HubSystemService', () => {
  let system: HubSystemService;
  let http: HttpTestingController;
  const auth = { renewSession: vi.fn() };

  beforeEach(() => {
    auth.renewSession.mockReset();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: HubAuthService, useValue: auth },
      ],
    });
    system = TestBed.inject(HubSystemService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('renews a session that lapsed while the page stood open, and asks once more', async () => {
    auth.renewSession.mockResolvedValue(true);
    const accepted = system.requestUpgrade('0.6.0');
    http.expectOne('/api/system/upgrade').flush(null, SIGNED_OUT);
    await vi.waitFor(() => {
      const again = http.expectOne('/api/system/upgrade');
      expect(again.request.body).toEqual({ release: '0.6.0' });
      again.flush({ release: '0.6.0' });
    });

    expect(await accepted).toEqual({ release: '0.6.0' });
  });

  it('fails when the hub will not renew the session', async () => {
    auth.renewSession.mockResolvedValue(false);
    const refused = system.requestSyncNow();
    http.expectOne('/api/system/sync-now').flush(null, SIGNED_OUT);

    await expect(refused).rejects.toMatchObject({ status: 401 });
  });

  it('does not ask again after a refusal of any other kind', async () => {
    const refused = system.requestUpgrade('0.6.0');
    http
      .expectOne('/api/system/upgrade')
      .flush({ message: 'No' }, { status: 409, statusText: 'Conflict' });

    await expect(refused).rejects.toMatchObject({ status: 409 });
    expect(auth.renewSession).not.toHaveBeenCalled();
  });
});
