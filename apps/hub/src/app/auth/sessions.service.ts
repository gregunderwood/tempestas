import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ApiErrorCode, type HubSessionSummary } from '@tempestas/domain';
import { type FindOptionsWhere, IsNull, MoreThan, Repository } from 'typeorm';
import { AccessRevocations } from '../common/access-revocations';
import { Clock } from '../common/clock';
import { generateSecretToken, hashSecretToken } from '../common/secret-tokens';
import { HUB_CONFIG } from '../config/config.module';
import type { HubConfig } from '../config/hub-config';
import type { PersonEntity } from '../people/models';
import { issueAccessToken, readSessionIdFrom } from './access-tokens';
import { RefreshTokenEntity, SessionEntity } from './models';
import { decideRefresh } from './refresh-decision';
import {
  ACCESS_TOKEN_LIFETIME_MS,
  type IssuedSession,
  REFRESH_TOKEN_LIFETIME_MS,
} from './session-lifetimes';

export class SessionEndedError extends Error {}

@Injectable()
export class SessionsService {
  private readonly logger = new Logger(SessionsService.name);

  constructor(
    @InjectRepository(SessionEntity)
    private readonly sessions: Repository<SessionEntity>,
    @InjectRepository(RefreshTokenEntity)
    private readonly refreshTokens: Repository<RefreshTokenEntity>,
    @Inject(HUB_CONFIG) private readonly config: HubConfig,
    private readonly clock: Clock,
    private readonly revocations: AccessRevocations,
  ) {}

  async start(
    personId: string,
    userAgent: string | null,
  ): Promise<IssuedSession> {
    const session = await this.sessions.save(
      this.sessions.create({
        personId,
        userAgent,
        expiresAt: this.refreshTokenExpiry(),
      }),
    );
    return this.issueTokens(session.id);
  }

  async refresh(presentedToken: string | undefined): Promise<IssuedSession> {
    const storedToken = await this.findRefreshToken(presentedToken);
    const session = storedToken
      ? await this.sessions.findOneBy({ id: storedToken.sessionId })
      : null;
    const outcome = decideRefresh(storedToken, session, this.clock.now());
    if (outcome === 'token-reused' && session) {
      await this.endSessionForReuse(session.id);
    }
    if (outcome !== 'rotate' || !storedToken) {
      throw new SessionEndedError(outcome);
    }
    // Losing this race means another request used the token first, so it was copied.
    const isFirstUse = await this.markUsed(storedToken);
    if (!isFirstUse) {
      await this.endSessionForReuse(storedToken.sessionId);
      throw new SessionEndedError('token-reused');
    }
    await this.sessions.update(
      { id: storedToken.sessionId },
      {
        lastRefreshedAt: this.clock.now(),
        expiresAt: this.refreshTokenExpiry(),
      },
    );
    return this.issueTokens(storedToken.sessionId);
  }

  readSessionId(accessToken: string | undefined): string | null {
    return readSessionIdFrom(accessToken, {
      key: this.config.sessionKey,
      now: this.clock.now(),
    });
  }

  async findSignedInPerson(sessionId: string): Promise<PersonEntity | null> {
    const session = await this.sessions.findOne({
      where: { id: sessionId, ...this.isLive() },
      relations: { person: true },
    });
    return session?.person ?? null;
  }

  async findSessionIdToEnd(
    accessToken: string | undefined,
    refreshToken: string | undefined,
  ): Promise<string | null> {
    const fromAccessToken = this.readSessionId(accessToken);
    if (fromAccessToken) {
      return fromAccessToken;
    }
    const storedToken = await this.findRefreshToken(refreshToken);
    return storedToken?.sessionId ?? null;
  }

  endSession(sessionId: string): Promise<boolean> {
    return this.endSessionWhere(sessionId, { endedAt: IsNull() });
  }

  async listLive(): Promise<HubSessionSummary[]> {
    const sessions = await this.sessions.find({
      where: this.isLive(),
      relations: { person: true },
      order: { startedAt: 'DESC' },
    });
    return sessions.map((session) => ({
      id: session.id,
      personEmail: session.person?.email ?? '',
      startedAt: session.startedAt.toISOString(),
      lastRefreshedAt: session.lastRefreshedAt?.toISOString() ?? null,
      userAgent: session.userAgent,
    }));
  }

  async revoke(sessionId: string): Promise<void> {
    if (!(await this.endSessionWhere(sessionId, this.isLive()))) {
      throw new NotFoundException({
        code: ApiErrorCode.NotFound,
        message: 'No live session has that id',
      });
    }
  }

  // A reused refresh token is the one sign a session's cookie was copied, so it must be seen.
  private async endSessionForReuse(sessionId: string): Promise<void> {
    await this.endSession(sessionId);
    this.logger.warn(`Refresh token reused; ended session ${sessionId}`);
  }

  // A site's open sockets ride on this session, so they close with it.
  private async endSessionWhere(
    sessionId: string,
    criteria: FindOptionsWhere<SessionEntity>,
  ): Promise<boolean> {
    const result = await this.sessions.update(
      { id: sessionId, ...criteria },
      { endedAt: this.clock.now() },
    );
    const isEnded = result.affected === 1;
    if (isEnded) {
      this.revocations.announce({ kind: 'session', sessionId });
    }
    return isEnded;
  }

  private isLive(): Pick<
    FindOptionsWhere<SessionEntity>,
    'endedAt' | 'expiresAt'
  > {
    return { endedAt: IsNull(), expiresAt: MoreThan(this.clock.now()) };
  }

  private refreshTokenExpiry(): Date {
    return new Date(this.clock.now().getTime() + REFRESH_TOKEN_LIFETIME_MS);
  }

  private async issueTokens(sessionId: string): Promise<IssuedSession> {
    const now = this.clock.now().getTime();
    const refreshToken = generateSecretToken();
    await this.refreshTokens.insert({
      sessionId,
      tokenHash: hashSecretToken(refreshToken),
      expiresAt: this.refreshTokenExpiry(),
    });
    const accessToken = issueAccessToken(
      sessionId,
      new Date(now + ACCESS_TOKEN_LIFETIME_MS),
      { key: this.config.sessionKey },
    );
    return { sessionId, accessToken, refreshToken };
  }

  private findRefreshToken(
    presentedToken: string | undefined,
  ): Promise<RefreshTokenEntity | null> {
    if (!presentedToken) {
      return Promise.resolve(null);
    }
    return this.refreshTokens.findOneBy({
      tokenHash: hashSecretToken(presentedToken),
    });
  }

  private async markUsed(storedToken: RefreshTokenEntity): Promise<boolean> {
    const result = await this.refreshTokens.update(
      { id: storedToken.id, usedAt: IsNull() },
      { usedAt: this.clock.now() },
    );
    return result.affected === 1;
  }
}
