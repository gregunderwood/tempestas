/** Plays the browser at the fake issuer: signs in as the given email and returns where it is sent back to. */
export async function followAuthorization(
  authorizationUrl: URL,
  email: string,
): Promise<URL> {
  const withHint = new URL(authorizationUrl);
  withHint.searchParams.set('login_hint', email);
  const response = await fetch(withHint, { redirect: 'manual' });
  const location = response.headers.get('location');
  if (!location) {
    throw new Error(`The fake issuer did not redirect: ${response.status}`);
  }
  return new URL(location);
}
