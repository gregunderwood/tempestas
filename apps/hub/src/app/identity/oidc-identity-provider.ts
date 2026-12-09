import {
  allowInsecureRequests,
  authorizationCodeGrant,
  buildAuthorizationUrl,
  calculatePKCECodeChallenge,
  ClientSecretPost,
  type Configuration,
  discovery,
  ResponseBodyError,
} from 'openid-client';
import {
  type AuthorizationRequest,
  IdentityProvider,
  UntrustedReplyError,
  type VerifiedIdentity,
} from './identity-provider';

const SCOPES = 'openid email profile';
const CODE_CHALLENGE_METHOD = 'S256';
// Lets a person who is signed in to several Google accounts choose the invited one.
const PROMPT = 'select_account';

export interface OidcSettings {
  issuerUrl: URL;
  clientId: string;
  clientSecret: string;
  callbackUrl: URL;
  isInsecureIssuerAllowed: boolean;
}

export class OidcIdentityProvider extends IdentityProvider {
  private configuration: Promise<Configuration> | null = null;

  constructor(private readonly settings: OidcSettings) {
    super();
  }

  async buildAuthorizationUrl(request: AuthorizationRequest): Promise<URL> {
    return buildAuthorizationUrl(await this.discover(), {
      redirect_uri: this.settings.callbackUrl.href,
      scope: SCOPES,
      state: request.state,
      nonce: request.nonce,
      code_challenge: await calculatePKCECodeChallenge(request.codeVerifier),
      code_challenge_method: CODE_CHALLENGE_METHOD,
      prompt: PROMPT,
    });
  }

  async completeSignIn(
    callbackUrl: URL,
    expected: AuthorizationRequest,
  ): Promise<VerifiedIdentity> {
    const configuration = await this.discover();
    try {
      const tokens = await authorizationCodeGrant(configuration, callbackUrl, {
        pkceCodeVerifier: expected.codeVerifier,
        expectedState: expected.state,
        expectedNonce: expected.nonce,
        idTokenExpected: true,
      });
      return readIdentity(tokens.claims());
    } catch (error) {
      if (error instanceof UntrustedReplyError) {
        throw error;
      }
      throw new UntrustedReplyError(describe(error));
    }
  }

  // Discovered on first use, and again after a failure, so the hub starts while the provider is unreachable.
  private discover(): Promise<Configuration> {
    if (!this.configuration) {
      this.configuration = this.runDiscovery().catch((error: unknown) => {
        this.configuration = null;
        throw error;
      });
    }
    return this.configuration;
  }

  private runDiscovery(): Promise<Configuration> {
    const { issuerUrl, clientId, clientSecret, isInsecureIssuerAllowed } =
      this.settings;
    return discovery(
      issuerUrl,
      clientId,
      undefined,
      // Google refuses the client when its ID arrives percent-encoded in a Basic header.
      ClientSecretPost(clientSecret),
      isInsecureIssuerAllowed ? { execute: [allowInsecureRequests] } : {},
    );
  }
}

function readIdentity(
  claims: Record<string, unknown> | undefined,
): VerifiedIdentity {
  const subject = claims?.['sub'];
  const email = claims?.['email'];
  if (typeof subject !== 'string' || typeof email !== 'string') {
    throw new UntrustedReplyError('The ID token has no subject or email');
  }
  const name = claims?.['name'];
  return {
    subject,
    email,
    isEmailVerified: claims?.['email_verified'] === true,
    displayName: typeof name === 'string' ? name : null,
  };
}

function describe(error: unknown): string {
  if (error instanceof ResponseBodyError) {
    return describeProviderRefusal(error);
  }
  return error instanceof Error ? error.message : String(error);
}

function describeProviderRefusal(error: ResponseBodyError): string {
  const explanation = error.error_description
    ? ` (${error.error_description})`
    : '';
  return `the provider answered ${error.status} ${error.error}${explanation}`;
}
