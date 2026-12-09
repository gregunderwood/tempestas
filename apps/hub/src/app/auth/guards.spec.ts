import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { ApiErrorCode } from '@tempestas/domain';
import {
  buildHubConfig,
  buildPerson,
  createHubRepositories,
  type HubRepositories,
} from '../../testing/hub.fixtures';
import { OwnerGuard } from './owner.guard';
import { SameOriginGuard } from './same-origin.guard';
import { ACCESS_COOKIE } from './session-cookies';
import { SessionsService } from './sessions.service';
import { SignedInGuard } from './signed-in.guard';
import type { SignedInRequest } from './signed-in-request';

function contextFor(request: Partial<SignedInRequest>): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as ExecutionContext;
}

describe('the hub guards', () => {
  let tables: HubRepositories;
  let sessions: SessionsService;
  let signedInGuard: SignedInGuard;

  beforeEach(() => {
    tables = createHubRepositories();
    tables.people.rows.push(
      buildPerson(),
      buildPerson({ id: 'owner', email: 'owner@example.com', isOwner: true }),
    );
    sessions = new SessionsService(
      tables.sessions.asRepository(),
      tables.refreshTokens.asRepository(),
      buildHubConfig(),
      tables.clock,
      tables.revocations,
    );
    signedInGuard = new SignedInGuard(sessions);
  });

  it('puts the signed-in person on the request', async () => {
    const issued = await sessions.start('person-visitor', null);
    const request: Partial<SignedInRequest> = {
      cookies: { [ACCESS_COOKIE]: issued.accessToken },
    };
    expect(await signedInGuard.canActivate(contextFor(request))).toBe(true);
    expect(request.signedIn).toMatchObject({
      sessionId: issued.sessionId,
      person: { email: 'visitor@example.com' },
    });
  });

  it('turns away a request with no cookie, a forged one, or a revoked session', async () => {
    const issued = await sessions.start('person-visitor', null);
    await sessions.revoke(issued.sessionId);
    for (const cookies of [
      {},
      { [ACCESS_COOKIE]: 'forged.token.value' },
      { [ACCESS_COOKIE]: issued.accessToken },
    ]) {
      await expect(
        signedInGuard.canActivate(contextFor({ cookies })),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    }
  });

  it('lets only the owner past the owner guard', () => {
    const ownerGuard = new OwnerGuard();
    const owner = tables.people.rows[1];
    const visitor = tables.people.rows[0];
    expect(
      ownerGuard.canActivate(
        contextFor({ signedIn: { person: owner, sessionId: 's' } }),
      ),
    ).toBe(true);
    expect(() =>
      ownerGuard.canActivate(
        contextFor({ signedIn: { person: visitor, sessionId: 's' } }),
      ),
    ).toThrow(ForbiddenException);
    expect(() => ownerGuard.canActivate(contextFor({}))).toThrow(
      ForbiddenException,
    );
  });
});

describe('SameOriginGuard', () => {
  const guard = new SameOriginGuard(
    buildHubConfig({ publicOrigin: new URL('https://tempestas.app') }),
  );

  function requestFrom(
    method: string,
    origin: string | undefined,
  ): ExecutionContext {
    const request = {
      method,
      get: (name: string) => (name === 'origin' ? origin : undefined),
    };
    return {
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
  }

  it("lets a change through from the hub's own origin", () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(
        guard.canActivate(requestFrom(method, 'https://tempestas.app')),
      ).toBe(true);
    }
  });

  it('refuses a change from another site, a sibling subdomain, or no origin at all', () => {
    for (const origin of [
      'https://evil.example',
      'https://greenhouse.tempestas.app',
      'http://tempestas.app',
      undefined,
    ]) {
      expect(() => guard.canActivate(requestFrom('POST', origin))).toThrow(
        expect.objectContaining({
          response: expect.objectContaining({
            code: ApiErrorCode.ForeignOrigin,
          }),
        }),
      );
    }
  });

  it('leaves reads alone, wherever they come from', () => {
    expect(
      guard.canActivate(requestFrom('GET', 'https://greenhouse.tempestas.app')),
    ).toBe(true);
    expect(guard.canActivate(requestFrom('GET', undefined))).toBe(true);
  });
});
