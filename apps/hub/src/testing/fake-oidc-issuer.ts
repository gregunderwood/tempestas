import {
  createHash,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
  sign,
} from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

const KEY_ID = 'fake-issuer-key';
const ID_TOKEN_LIFETIME_SECONDS = 300;
const MILLISECONDS_PER_SECOND = 1_000;
const HTTP_OK = 200;
const HTTP_FOUND = 302;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_NOT_FOUND = 404;

export interface FakeAccount {
  email: string;
  name: string;
  isEmailVerified: boolean;
}

export interface FakeIssuerOptions {
  clientId: string;
  clientSecret: string;
  redirectUris: string[];
  accounts: FakeAccount[];
  port?: number;
}

export interface RunningFakeIssuer {
  issuerUrl: URL;
  stop(): Promise<void>;
}

interface PendingAuthorization {
  redirectUri: string;
  state: string;
  nonce: string;
  codeChallenge: string;
}

interface IssuedCode extends PendingAuthorization {
  account: FakeAccount;
}

/** An OpenID provider on this machine, so sign-in is tested with no network and no Google. */
export async function startFakeOidcIssuer(
  options: FakeIssuerOptions,
): Promise<RunningFakeIssuer> {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const pendingAuthorizations = new Map<string, PendingAuthorization>();
  const issuedCodes = new Map<string, IssuedCode>();
  let issuerUrl = new URL('http://127.0.0.1');

  const server = createServer((request, response) => {
    void handle(request, response).catch((error: unknown) =>
      respond(response, HTTP_BAD_REQUEST, { error: String(error) }),
    );
  });

  async function handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const url = new URL(request.url ?? '/', issuerUrl);
    const route = `${request.method} ${url.pathname}`;
    if (route === 'GET /.well-known/openid-configuration') {
      return respond(response, HTTP_OK, describeIssuer(issuerUrl));
    }
    if (route === 'GET /jwks') {
      return respond(response, HTTP_OK, { keys: [publicJwk(publicKey)] });
    }
    if (route === 'GET /authorize') {
      return authorize(url, response);
    }
    if (route === 'GET /approve') {
      return approve(url, response);
    }
    if (route === 'POST /token') {
      return exchangeCode(request, response);
    }
    respond(response, HTTP_NOT_FOUND, { error: 'not_found' });
  }

  function authorize(url: URL, response: ServerResponse): void {
    const parameters = url.searchParams;
    const redirectUri = parameters.get('redirect_uri') ?? '';
    const isKnownClient =
      parameters.get('client_id') === options.clientId &&
      options.redirectUris.includes(redirectUri);
    if (!isKnownClient) {
      return respond(response, HTTP_BAD_REQUEST, { error: 'unknown_client' });
    }
    const requestId = randomBytes(16).toString('base64url');
    pendingAuthorizations.set(requestId, {
      redirectUri,
      state: parameters.get('state') ?? '',
      nonce: parameters.get('nonce') ?? '',
      codeChallenge: parameters.get('code_challenge') ?? '',
    });
    const loginHint = parameters.get('login_hint');
    if (loginHint) {
      return redirectWithCode(requestId, findAccount(loginHint), response);
    }
    response.writeHead(HTTP_OK, { 'content-type': 'text/html' });
    response.end(renderAccountChooser(requestId, options.accounts));
  }

  function approve(url: URL, response: ServerResponse): void {
    const requestId = url.searchParams.get('request') ?? '';
    const email = url.searchParams.get('email') ?? '';
    redirectWithCode(requestId, findAccount(email), response);
  }

  function redirectWithCode(
    requestId: string,
    account: FakeAccount,
    response: ServerResponse,
  ): void {
    const pending = pendingAuthorizations.get(requestId);
    pendingAuthorizations.delete(requestId);
    if (!pending) {
      return respond(response, HTTP_BAD_REQUEST, { error: 'unknown_request' });
    }
    const code = randomBytes(24).toString('base64url');
    issuedCodes.set(code, { ...pending, account });
    const callback = new URL(pending.redirectUri);
    callback.searchParams.set('code', code);
    callback.searchParams.set('state', pending.state);
    response.writeHead(HTTP_FOUND, { location: callback.href });
    response.end();
  }

  async function exchangeCode(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    if (!isClientAuthenticated(request, options)) {
      return respond(response, HTTP_UNAUTHORIZED, { error: 'invalid_client' });
    }
    const form = new URLSearchParams(await readBody(request));
    const code = form.get('code') ?? '';
    const issued = issuedCodes.get(code);
    issuedCodes.delete(code);
    const isGrantValid =
      issued !== undefined &&
      form.get('grant_type') === 'authorization_code' &&
      form.get('redirect_uri') === issued.redirectUri &&
      challengeFor(form.get('code_verifier') ?? '') === issued.codeChallenge;
    if (!isGrantValid) {
      return respond(response, HTTP_BAD_REQUEST, { error: 'invalid_grant' });
    }
    respond(response, HTTP_OK, {
      access_token: randomBytes(24).toString('base64url'),
      token_type: 'Bearer',
      expires_in: ID_TOKEN_LIFETIME_SECONDS,
      id_token: signIdToken(issued, issuerUrl, options.clientId, privateKey),
    });
  }

  function findAccount(email: string): FakeAccount {
    return (
      options.accounts.find((account) => account.email === email) ?? {
        email,
        name: email,
        isEmailVerified: true,
      }
    );
  }

  await new Promise<void>((resolve) =>
    server.listen(options.port ?? 0, '127.0.0.1', resolve),
  );
  issuerUrl = new URL(
    `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  );
  return { issuerUrl, stop: () => stopServer(server) };
}

function describeIssuer(issuerUrl: URL): Record<string, unknown> {
  const issuer = issuerUrl.href.replace(/\/$/, '');
  return {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    jwks_uri: `${issuer}/jwks`,
    response_types_supported: ['code'],
    subject_types_supported: ['public'],
    id_token_signing_alg_values_supported: ['RS256'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['client_secret_basic'],
  };
}

function publicJwk(publicKey: KeyObject): Record<string, unknown> {
  return {
    ...publicKey.export({ format: 'jwk' }),
    kid: KEY_ID,
    alg: 'RS256',
    use: 'sig',
  };
}

function signIdToken(
  issued: IssuedCode,
  issuerUrl: URL,
  clientId: string,
  privateKey: KeyObject,
): string {
  const issuedAt = Math.floor(Date.now() / MILLISECONDS_PER_SECOND);
  const header = { alg: 'RS256', typ: 'JWT', kid: KEY_ID };
  const claims = {
    iss: issuerUrl.href.replace(/\/$/, ''),
    aud: clientId,
    sub: createHash('sha256').update(issued.account.email).digest('hex'),
    email: issued.account.email,
    email_verified: issued.account.isEmailVerified,
    name: issued.account.name,
    nonce: issued.nonce,
    iat: issuedAt,
    exp: issuedAt + ID_TOKEN_LIFETIME_SECONDS,
  };
  const signingInput = `${encodeJson(header)}.${encodeJson(claims)}`;
  const signature = sign('sha256', Buffer.from(signingInput), privateKey);
  return `${signingInput}.${signature.toString('base64url')}`;
}

function encodeJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function challengeFor(codeVerifier: string): string {
  return createHash('sha256').update(codeVerifier).digest('base64url');
}

// Each half is form-encoded before joining, as RFC 6749 asks, so compare them decoded.
function isClientAuthenticated(
  request: IncomingMessage,
  options: FakeIssuerOptions,
): boolean {
  const [scheme, encoded] = (request.headers.authorization ?? '').split(' ');
  if (scheme !== 'Basic' || !encoded) {
    return false;
  }
  const [clientId, clientSecret] = Buffer.from(encoded, 'base64')
    .toString('utf8')
    .split(':')
    .map((part) => decodeURIComponent(part.replaceAll('+', ' ')));
  return clientId === options.clientId && clientSecret === options.clientSecret;
}

function renderAccountChooser(
  requestId: string,
  accounts: FakeAccount[],
): string {
  const choices = accounts
    .map((account) => {
      const approveUrl = `/approve?request=${encodeURIComponent(requestId)}&email=${encodeURIComponent(account.email)}`;
      const verification = account.isEmailVerified
        ? ''
        : ' (email not verified)';
      return `<li><a class="account" href="${approveUrl}">${escapeHtml(account.name)}<span>${escapeHtml(account.email)}${verification}</span></a></li>`;
    })
    .join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Choose an account</title><style>
body{font-family:Roboto,Arial,sans-serif;background:#f1f3f4;margin:0;display:grid;place-items:center;min-height:100vh}
main{background:#fff;border-radius:16px;padding:32px;width:min(400px,90vw);box-shadow:0 1px 3px #0003}
h1{font-size:22px;font-weight:400;margin:0 0 4px}p{color:#5f6368;margin:0 0 24px;font-size:14px}
ul{list-style:none;padding:0;margin:0}li+li{border-top:1px solid #e0e0e0}
.account{display:flex;flex-direction:column;padding:12px 8px;color:#202124;text-decoration:none}
.account:hover{background:#f8f9fa}.account span{color:#5f6368;font-size:13px}
</style></head><body><main><h1>Choose an account</h1><p>Fake identity provider, for development only</p><ul>${choices}</ul></main></body></html>`;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function respond(
  response: ServerResponse,
  status: number,
  body: Record<string, unknown>,
): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

function stopServer(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}
