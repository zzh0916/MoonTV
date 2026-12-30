/** @jest-environment node */

import { isPrivateHost, safeFetch, validatePublicHttpUrl } from '@/lib/net';

function makeResponse(
  body: string | null,
  init: { status: number; headers?: Record<string, string> }
): Response {
  const headerMap = new Map(
    Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])
  );
  return {
    status: init.status,
    ok: init.status >= 200 && init.status < 300,
    headers: {
      get: (name: string) => headerMap.get(name.toLowerCase()) ?? null,
    },
    text: async () => body ?? '',
  } as unknown as Response;
}

describe('net SSRF helpers', () => {
  test('isPrivateHost blocks loopback, private, CGNAT, metadata, obfuscated, and IPv6 hosts', () => {
    const blocked = [
      'localhost',
      'sub.localhost',
      'printer.local',
      'metadata.internal',
      '127.0.0.1',
      '10.0.0.5',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '2130706433',
      '0x7f000001',
      '0177.0.0.1',
      '::1',
      '[::1]',
      'fe80::1',
      'fc00::1',
      '::ffff:127.0.0.1',
    ];
    for (const host of blocked) {
      expect(isPrivateHost(host)).toBe(true);
    }

    const allowed = [
      'example.com',
      'img3.doubanio.com',
      '8.8.8.8',
      '172.32.0.1',
      '100.128.0.1',
    ];
    for (const host of allowed) {
      expect(isPrivateHost(host)).toBe(false);
    }
  });

  test('validatePublicHttpUrl enforces scheme and allowIpLiteral', () => {
    expect(validatePublicHttpUrl('https://example.com/a.m3u8')).not.toBeNull();
    expect(validatePublicHttpUrl('http://8.8.8.8/a.m3u8')).not.toBeNull();
    expect(
      validatePublicHttpUrl('http://8.8.8.8/a.m3u8', { allowIpLiteral: false })
    ).toBeNull();
    expect(validatePublicHttpUrl('file:///etc/passwd')).toBeNull();
    expect(validatePublicHttpUrl('http://127.0.0.1:8080/secret')).toBeNull();
    expect(validatePublicHttpUrl('not a url')).toBeNull();
  });

  test('safeFetch allows public 200 responses and follows safe redirects', async () => {
    const originalFetch = global.fetch;
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        makeResponse(null, {
          status: 302,
          headers: { location: 'https://cdn.example.com/stream.m3u8' },
        })
      )
      .mockResolvedValueOnce(makeResponse('#EXTM3U', { status: 200 }));

    try {
      const { response, finalUrl } = await safeFetch(
        'https://example.com/start.m3u8'
      );
      expect(response.status).toBe(200);
      expect(finalUrl).toBe('https://cdn.example.com/stream.m3u8');
      expect(global.fetch).toHaveBeenCalledTimes(2);
    } finally {
      global.fetch = originalFetch;
    }
  });

  test('safeFetch blocks redirects to private/metadata IPs', async () => {
    const originalFetch = global.fetch;
    global.fetch = jest.fn().mockResolvedValueOnce(
      makeResponse(null, {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data/' },
      })
    );

    try {
      await expect(
        safeFetch('https://example.com/redirect-to-meta')
      ).rejects.toThrow('Blocked unsafe redirect target');
    } finally {
      global.fetch = originalFetch;
    }
  });

  test('safeFetch enforces maxRedirects', async () => {
    const originalFetch = global.fetch;
    global.fetch = jest.fn().mockImplementation(async () =>
      makeResponse(null, {
        status: 302,
        headers: { location: 'https://example.com/loop' },
      })
    );

    try {
      await expect(
        safeFetch('https://example.com/loop', { maxRedirects: 2 })
      ).rejects.toThrow('Too many redirects');
    } finally {
      global.fetch = originalFetch;
    }
  });
});
