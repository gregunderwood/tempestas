import {
  buildLeaderHeaders,
  buildLeaderUpgradeHeaders,
  buildViewerHeaders,
  formatSwitchingProtocols,
} from './leader-headers';
import { readCookieFromHeader } from './site-cookie';

describe('the headers passed between viewer and leader', () => {
  it("keeps the hub's cookie, credentials and method overrides from the leader, and names the leader as host", () => {
    expect(
      buildLeaderHeaders(
        {
          host: 'north-greenhouse.tempestas.app',
          accept: 'application/json',
          cookie: '__Host-hub_site=secret',
          authorization: 'Bearer secret',
          'x-http-method-override': 'POST',
          'x-forwarded-for': '203.0.113.10',
          connection: 'keep-alive, x-private',
          'x-private': 'hop',
          'transfer-encoding': 'chunked',
          'content-length': '2',
        },
        '100.64.0.10:7000',
      ),
    ).toEqual({
      host: '100.64.0.10:7000',
      accept: 'application/json',
      'content-length': '2',
    });
  });

  it('frames a polling body of unknown length as chunked toward the leader', () => {
    expect(
      buildLeaderHeaders(
        { 'transfer-encoding': 'chunked', 'content-type': 'text/plain' },
        'leader:7000',
      ),
    ).toEqual({
      host: 'leader:7000',
      'content-type': 'text/plain',
      'transfer-encoding': 'chunked',
    });
  });

  it('asks the leader for a WebSocket only on an upgrade', () => {
    expect(
      buildLeaderUpgradeHeaders(
        {
          'sec-websocket-key': 'key',
          upgrade: 'websocket',
          connection: 'Upgrade',
        },
        'leader:7000',
      ),
    ).toEqual({
      host: 'leader:7000',
      'sec-websocket-key': 'key',
      connection: 'Upgrade',
      upgrade: 'websocket',
    });
  });

  it('never lets the leader set a cookie on the site', () => {
    expect(
      buildViewerHeaders({
        'content-type': 'text/html',
        'set-cookie': ['io=abc'],
        connection: 'close',
      }),
    ).toEqual({ 'content-type': 'text/html' });
    const head = formatSwitchingProtocols({
      'sec-websocket-accept': 'accepted',
      'set-cookie': ['io=abc'],
    });
    expect(head).toBe(
      'HTTP/1.1 101 Switching Protocols\r\nsec-websocket-accept: accepted\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\r\n',
    );
  });
});

describe('readCookieFromHeader', () => {
  it('finds the named cookie among others, and nothing when it is absent or empty', () => {
    const header = 'theme=dark; __Host-hub_site=token.value; other=1';
    expect(readCookieFromHeader(header, '__Host-hub_site')).toBe('token.value');
    expect(readCookieFromHeader(header, 'missing')).toBeUndefined();
    expect(
      readCookieFromHeader('__Host-hub_site=', '__Host-hub_site'),
    ).toBeUndefined();
    expect(readCookieFromHeader(undefined, '__Host-hub_site')).toBeUndefined();
    expect(
      readCookieFromHeader('malformed', '__Host-hub_site'),
    ).toBeUndefined();
  });
});
