import {
  createTraceContext,
  runWithTrace,
  traceHeaders,
} from '../tracing/trace-context';
import { getInternal, InternalCallError, postInternal } from './internal-http';

describe('postInternal', () => {
  const fetchSpy = jest.spyOn(globalThis, 'fetch');

  afterEach(() => fetchSpy.mockReset());
  afterAll(() => fetchSpy.mockRestore());

  it('내부 토큰 헤더와 JSON 바디로 POST하고 끝의 슬래시는 정리한다', async () => {
    fetchSpy.mockResolvedValue({ ok: true, status: 201 } as Response);

    await postInternal('attention', 'http://attention/', '/internal/x', 'tok', {
      a: 1,
    });

    expect(fetchSpy).toHaveBeenCalledWith('http://attention/internal/x', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Token': 'tok',
      },
      body: JSON.stringify({ a: 1 }),
      signal: expect.any(AbortSignal) as AbortSignal,
    });
  });

  it('GET은 바디 없이 내부 토큰 헤더만 보낸다', async () => {
    fetchSpy.mockResolvedValue({ ok: true, status: 200 } as Response);

    await getInternal('expo', 'http://expo/', '/internal/expo?page=0', 'tok');

    expect(fetchSpy).toHaveBeenCalledWith('http://expo/internal/expo?page=0', {
      method: 'GET',
      headers: { 'X-Internal-Token': 'tok' },
      signal: expect.any(AbortSignal) as AbortSignal,
    });
  });

  it('요청 처리 중이면 POST와 GET에 traceparent를 싣고 내부 토큰은 그대로 둔다', async () => {
    fetchSpy.mockResolvedValue({ ok: true, status: 200 } as Response);
    const trace = createTraceContext();

    await runWithTrace(trace, async () => {
      await postInternal('user', 'http://u', '/p', 'tok', {});
      await getInternal('expo', 'http://e', '/p', 'tok');
    });

    for (const [, init] of fetchSpy.mock.calls) {
      expect(init?.headers).toMatchObject({
        traceparent: traceHeaders(trace).traceparent,
        'X-Internal-Token': 'tok',
      });
    }
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('이어 받은 tracestate는 싣고, 없으면 tracestate 헤더를 보내지 않는다', async () => {
    fetchSpy.mockResolvedValue({ ok: true, status: 200 } as Response);
    const joined = createTraceContext({
      traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      tracestate: 'congo=t61rcWkgMzE,rojo=00f067aa0ba902b7',
    });

    await runWithTrace(joined, async () =>
      getInternal('expo', 'http://e', '/p', 'tok'),
    );
    await runWithTrace(createTraceContext(), async () =>
      getInternal('expo', 'http://e', '/p', 'tok'),
    );

    const [withState, withoutState] = fetchSpy.mock.calls.map(
      ([, init]) => init?.headers,
    );
    expect(withState).toMatchObject({
      tracestate: 'congo=t61rcWkgMzE,rojo=00f067aa0ba902b7',
    });
    expect(withoutState).not.toHaveProperty('tracestate');
  });

  it('2xx가 아니면 URL과 토큰 없이 서비스 이름과 상태만 담아 던진다', async () => {
    fetchSpy.mockResolvedValue({ ok: false, status: 503 } as Response);

    const error = await postInternal(
      'user',
      'http://u',
      '/p',
      'secret-token',
      {},
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(InternalCallError);
    expect((error as Error).message).toBe('user responded 503');
  });

  it('연결 실패도 원인 문자열을 숨기고 던진다', async () => {
    fetchSpy.mockRejectedValue(new Error('ECONNREFUSED http://u secret-token'));

    const error = await postInternal(
      'user',
      'http://u',
      '/p',
      'secret-token',
      {},
    ).catch((e: unknown) => e);

    expect((error as Error).message).toBe('user unreachable');
  });
});
