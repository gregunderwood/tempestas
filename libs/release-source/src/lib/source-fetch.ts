const FETCH_TIMEOUT_MILLISECONDS = 10_000;
const INDEX_BYTE_LIMIT = 4 * 1024 * 1024;
const RECORD_BYTE_LIMIT = 256 * 1024;

export class SourceProblem extends Error {}

export function fetchIndexBytes(
  fetchFile: typeof fetch,
  url: string,
): Promise<Buffer> {
  return fetchBytes(fetchFile, url, INDEX_BYTE_LIMIT);
}

export async function fetchText(
  fetchFile: typeof fetch,
  url: string,
): Promise<string> {
  return (await fetchBytes(fetchFile, url, RECORD_BYTE_LIMIT)).toString('utf8');
}

export async function fetchOptionalText(
  fetchFile: typeof fetch,
  url: string,
): Promise<string | null> {
  const response = await requestFile(fetchFile, url);
  if (!response.ok) {
    return null;
  }
  return (await readLimitedBody(response, url, RECORD_BYTE_LIMIT)).toString(
    'utf8',
  );
}

async function fetchBytes(
  fetchFile: typeof fetch,
  url: string,
  byteLimit: number,
): Promise<Buffer> {
  const response = await requestFile(fetchFile, url);
  if (!response.ok) {
    throw new SourceProblem(`${url} answered ${response.status}.`);
  }
  return readLimitedBody(response, url, byteLimit);
}

async function requestFile(
  fetchFile: typeof fetch,
  url: string,
): Promise<Response> {
  try {
    return await fetchFile(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MILLISECONDS),
    });
  } catch (error: unknown) {
    throw new SourceProblem(
      `could not reach ${url}: ${describeSourceProblem(error)}`,
    );
  }
}

// Stopped at the limit, so a source that serves too much cannot fill the server's memory.
async function readLimitedBody(
  response: Response,
  url: string,
  byteLimit: number,
): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let byteCount = 0;
  const reader = response.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    byteCount += value.length;
    if (byteCount > byteLimit) {
      await reader.cancel();
      throw new SourceProblem(
        `${url} is larger than the ${byteLimit} bytes expected of it.`,
      );
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

// Node's fetch says only "fetch failed" and keeps the reason, such as ECONNREFUSED, in its cause.
export function describeSourceProblem(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  const { cause } = error as { cause?: unknown };
  return cause instanceof Error
    ? `${error.message}: ${cause.message}`
    : error.message;
}
