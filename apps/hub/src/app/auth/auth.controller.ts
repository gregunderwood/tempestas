import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  HUB_PAGE_PATHS,
  type HubPerson,
  SIGN_IN_FAILED_QUERY,
  SIGN_IN_REFUSAL_QUERY,
} from '@tempestas/domain';
import type { Request, Response } from 'express';
import { HUB_CONFIG } from '../config/config.module';
import type { HubConfig } from '../config/hub-config';
import { toHubPerson } from '../people/hub-person';
import {
  ACCESS_COOKIE,
  clearSessionCookies,
  clearSignInStateCookie,
  readCookie,
  REFRESH_COOKIE,
  setSessionCookies,
  setSignInStateCookie,
  SIGN_IN_STATE_COOKIE,
} from './session-cookies';
import { SessionEndedError, SessionsService } from './sessions.service';
import { CurrentSignIn } from './signed-in.decorator';
import { notSignedIn, SignedInGuard } from './signed-in.guard';
import type { SignedIn } from './signed-in-request';
import { SignInService, type SignInOutcome } from './sign-in.service';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly signIn: SignInService,
    private readonly sessions: SessionsService,
    @Inject(HUB_CONFIG) private readonly config: HubConfig,
  ) {}

  @Get('sign-in')
  async startSignIn(@Res() response: Response): Promise<void> {
    const { authorizationUrl, state } = await this.signIn.start();
    setSignInStateCookie(response, state);
    response.redirect(authorizationUrl.href);
  }

  @Get('callback')
  async completeSignIn(
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const outcome = await this.signIn.complete({
      callbackUrl: new URL(request.originalUrl, this.config.callbackUrl),
      stateFromCookie: readCookie(request, SIGN_IN_STATE_COOKIE),
      userAgent: request.get('user-agent') ?? null,
    });
    clearSignInStateCookie(response);
    if (outcome.kind === 'signed-in') {
      setSessionCookies(response, outcome.session);
    }
    response.redirect(this.pageAfter(outcome).href);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.NO_CONTENT)
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    try {
      const session = await this.sessions.refresh(
        readCookie(request, REFRESH_COOKIE),
      );
      setSessionCookies(response, session);
    } catch (error) {
      if (error instanceof SessionEndedError) {
        clearSessionCookies(response);
        throw notSignedIn();
      }
      throw error;
    }
  }

  @Post('sign-out')
  @HttpCode(HttpStatus.NO_CONTENT)
  async signOut(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    const sessionId = await this.sessions.findSessionIdToEnd(
      readCookie(request, ACCESS_COOKIE),
      readCookie(request, REFRESH_COOKIE),
    );
    if (sessionId) {
      await this.sessions.endSession(sessionId);
    }
    clearSessionCookies(response);
  }

  @Get('me')
  @UseGuards(SignedInGuard)
  me(@CurrentSignIn() signedIn: SignedIn): HubPerson {
    return toHubPerson(signedIn.person);
  }

  private pageAfter(outcome: SignInOutcome): URL {
    if (outcome.kind === 'signed-in') {
      return new URL(HUB_PAGE_PATHS.home, this.config.publicOrigin);
    }
    if (outcome.kind === 'refused') {
      const refusedPage = new URL(
        HUB_PAGE_PATHS.refused,
        this.config.publicOrigin,
      );
      refusedPage.searchParams.set(SIGN_IN_REFUSAL_QUERY, outcome.refusal);
      return refusedPage;
    }
    const signInPage = new URL(HUB_PAGE_PATHS.signIn, this.config.publicOrigin);
    signInPage.searchParams.set(SIGN_IN_FAILED_QUERY, '1');
    return signInPage;
  }
}
