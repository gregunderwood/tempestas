import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TALDAIN, VERA } from '../testing/hub-people.fixtures';
import { HubSitesService } from './hub-sites.service';

describe('HubSitesService', () => {
  let sites: HubSitesService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    sites = TestBed.inject(HubSitesService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('asks for the sites the person may see, the access list and the people', async () => {
    const listing = sites.listSites();
    http.expectOne('/api/sites').flush([TALDAIN]);
    expect(await listing).toEqual([TALDAIN]);
    const access = sites.listAccess();
    http.expectOne('/api/sites/access').flush([]);
    expect(await access).toEqual([]);
    const people = sites.listPeople();
    http.expectOne('/api/people').flush([VERA]);
    expect(await people).toEqual([VERA]);
  });

  it('asks for a ticket to open a site', async () => {
    const asking = sites.requestTicket('taldain');
    const ticketRequest = http.expectOne('/api/sites/taldain/ticket');
    expect(ticketRequest.request.method).toBe('POST');
    const ticket = {
      ticket: 'abc',
      enterUrl: 'https://taldain.tempestas.app/.hub/enter?ticket=abc',
    };
    ticketRequest.flush(ticket);
    expect(await asking).toEqual(ticket);
  });

  it('grants only the viewer role, and revokes by person', async () => {
    const granting = sites.grantViewer('taldain', VERA.email);
    const grantRequest = http.expectOne('/api/sites/taldain/grants');
    expect(grantRequest.request.method).toBe('POST');
    expect(grantRequest.request.body).toEqual({
      email: VERA.email,
      role: 'viewer',
    });
    grantRequest.flush({});
    await granting;
    const revoking = sites.revoke('taldain', VERA.id);
    const revokeRequest = http.expectOne(
      `/api/sites/taldain/grants/${VERA.id}`,
    );
    expect(revokeRequest.request.method).toBe('DELETE');
    revokeRequest.flush(null);
    await revoking;
  });
});
