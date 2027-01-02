import {
  hasRequestBody,
  isAllowedForViewer,
  type ViewerRequest,
} from './viewer-rule';

function request(
  method: string,
  target: string,
  upgrade?: string,
): ViewerRequest {
  return { method, target, upgrade, hasBody: false };
}

function requestWithBody(
  method: string,
  target: string,
  upgrade?: string,
): ViewerRequest {
  return { ...request(method, target, upgrade), hasBody: true };
}

describe('the viewer rule', () => {
  it.each([
    ['GET', '/'],
    ['GET', '/api/devices'],
    ['GET', '/api/readings?from=2026-12-01'],
    ['HEAD', '/main-ABCDEFGH.js'],
    ['GET', '/socket.io/?EIO=4&transport=polling&t=abc'],
  ])('lets a viewer look: %s %s', (method, target) => {
    expect(isAllowedForViewer(request(method, target))).toBe(true);
  });

  it('lets the dashboard socket poll and upgrade at /socket.io/', () => {
    expect(
      isAllowedForViewer(
        request('POST', '/socket.io/?EIO=4&transport=polling&sid=abc'),
      ),
    ).toBe(true);
    expect(
      isAllowedForViewer(
        request('GET', '/socket.io/?EIO=4&transport=websocket', 'websocket'),
      ),
    ).toBe(true);
    expect(
      isAllowedForViewer(request('GET', '/socket.io/?EIO=4', ' WebSocket ')),
    ).toBe(true);
  });

  it.each([
    ['POST', '/api/devices/1/on'],
    ['PUT', '/api/zones/zone-1'],
    ['PATCH', '/api/devices/1'],
    ['DELETE', '/api/nodes/1'],
    ['POST', '/api/machines'],
    ['DELETE', '/api/machines/1'],
    ['POST', '/api/machines/join'],
    ['POST', '/api/boxes/join'],
    ['OPTIONS', '/api/devices'],
    ['TRACE', '/'],
    ['CONNECT', '/'],
    ['PROPFIND', '/'],
    ['post', '/socket.io/'],
    ['POST', '/api/socket.io/'],
    ['POST', '/socket.io'],
    ['POST', '/socket.io/x'],
    ['POST', '/socket.io%2F'],
    ['POST', '/socket.io/../api/devices/1/on'],
    ['POST', '/socket.io/%2e%2e/api/devices/1/on'],
    ['POST', 'http://leader/socket.io/'],
    ['GET', 'http://leader/api/devices'],
    ['GET', '*'],
    ['GET', ''],
  ])('refuses %s %s', (method, target) => {
    expect(isAllowedForViewer(request(method, target))).toBe(false);
  });

  it.each([
    ['GET', '/api/devices', 'websocket'],
    ['GET', '/socket.io/x', 'websocket'],
    ['POST', '/socket.io/', 'websocket'],
    ['GET', '/socket.io/', 'h2c'],
    ['GET', '/', 'h2c'],
    ['GET', '/socket.io/', ''],
  ])(
    'refuses an upgrade by %s to %s asking for %s',
    (method, target, upgrade) => {
      expect(isAllowedForViewer(request(method, target, upgrade))).toBe(false);
    },
  );

  it('lets only the polling POST carry a body', () => {
    expect(
      isAllowedForViewer(
        requestWithBody('POST', '/socket.io/?EIO=4&transport=polling&sid=abc'),
      ),
    ).toBe(true);
  });

  it.each([
    ['GET', '/api/nodes', undefined],
    ['HEAD', '/', undefined],
    ['GET', '/socket.io/?EIO=4&transport=polling', undefined],
    ['GET', '/socket.io/?EIO=4&transport=websocket', 'websocket'],
  ])(
    'refuses %s %s carrying a body, so nothing can ride inside it to the leader',
    (method, target, upgrade) => {
      expect(isAllowedForViewer(requestWithBody(method, target, upgrade))).toBe(
        false,
      );
    },
  );

  it.each([
    [{ 'transfer-encoding': 'chunked' }, true],
    [{ 'content-length': '12' }, true],
    [{ 'content-length': '0' }, false],
    [{}, false],
  ])('reads %j as carrying a body: %s', (headers, isBody) => {
    expect(hasRequestBody(headers)).toBe(isBody);
  });

  it('refuses a request with no method or no target at all', () => {
    expect(
      isAllowedForViewer({
        method: undefined,
        target: '/',
        upgrade: undefined,
        hasBody: false,
      }),
    ).toBe(false);
    expect(
      isAllowedForViewer({
        method: 'GET',
        target: undefined,
        upgrade: undefined,
        hasBody: false,
      }),
    ).toBe(false);
  });
});
