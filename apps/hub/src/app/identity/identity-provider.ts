export interface AuthorizationRequest {
  state: string;
  nonce: string;
  codeVerifier: string;
}

export interface VerifiedIdentity {
  /** The provider's stable id for the account. */
  subject: string;
  email: string;
  isEmailVerified: boolean;
  displayName: string | null;
}

/** Thrown when the provider's reply fails a check, so nothing in it can be believed. */
export class UntrustedReplyError extends Error {}

/** The identity port: Google today, any OIDC provider or a local one later. */
export abstract class IdentityProvider {
  abstract buildAuthorizationUrl(request: AuthorizationRequest): Promise<URL>;

  /** Exchanges the callback for a verified identity, or throws UntrustedReplyError. */
  abstract completeSignIn(
    callbackUrl: URL,
    expected: AuthorizationRequest,
  ): Promise<VerifiedIdentity>;
}
