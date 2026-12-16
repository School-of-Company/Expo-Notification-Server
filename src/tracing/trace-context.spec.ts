import {
  createTraceContext,
  currentTrace,
  runWithTrace,
  traceHeaders,
} from './trace-context';

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const SPAN_ID = '00f067aa0ba902b7';
const TRACEPARENT = `00-${TRACE_ID}-${SPAN_ID}-01`;

describe('trace context', () => {
  it('유효한 traceparent는 같은 trace에 잇고 이 서비스의 span을 부모로 넘긴다', () => {
    const span = createTraceContext({ traceparent: TRACEPARENT });

    expect(span.traceId).toBe(TRACE_ID);
    expect(span.spanId).toMatch(/^[0-9a-f]{16}$/u);
    expect(span.spanId).not.toBe(SPAN_ID);
    expect(traceHeaders(span)).toEqual({
      traceparent: `00-${TRACE_ID}-${span.spanId}-01`,
    });
  });

  it('sampled 플래그를 따르고 모르는 플래그는 0으로 보낸다', () => {
    const notSampled = createTraceContext({
      traceparent: `00-${TRACE_ID}-${SPAN_ID}-00`,
    });
    const unknownFlags = createTraceContext({
      traceparent: `cc-${TRACE_ID}-${SPAN_ID}-ff-future`,
    });

    expect(traceHeaders(notSampled).traceparent).toMatch(/-00$/u);
    expect(traceHeaders(unknownFlags).traceparent).toBe(
      `00-${TRACE_ID}-${unknownFlags.spanId}-01`,
    );
  });

  it('플래그 03(sampled + random)도 sampled로 보고 같은 trace에 잇는다', () => {
    const span = createTraceContext({
      traceparent: `00-${TRACE_ID}-${SPAN_ID}-03`,
    });

    expect(span.traceId).toBe(TRACE_ID);
    expect(traceHeaders(span).traceparent).toBe(
      `00-${TRACE_ID}-${span.spanId}-01`,
    );
  });

  it('유효한 traceparent와 함께 온 tracestate를 하위 호출에 넘긴다', () => {
    const span = createTraceContext({
      traceparent: TRACEPARENT,
      tracestate: 'congo=t61rcWkgMzE,rojo=00f067aa0ba902b7',
    });

    expect(traceHeaders(span).tracestate).toBe(
      'congo=t61rcWkgMzE,rojo=00f067aa0ba902b7',
    );
  });

  it.each([
    {},
    { traceparent: 'garbage', tracestate: 'congo=t61rcWkgMzE' },
    {
      traceparent: TRACEPARENT.toUpperCase(),
      tracestate: 'congo=t61rcWkgMzE',
    },
  ])(
    'traceparent가 없거나 틀리면(%o) 새 trace를 시작하고 tracestate는 버린다',
    (headers) => {
      const span = createTraceContext(headers);
      const outgoing = traceHeaders(span);

      expect(span.traceId).toMatch(/^[0-9a-f]{32}$/u);
      expect(span.traceId).not.toBe(TRACE_ID);
      expect(outgoing.traceparent).toBe(`00-${span.traceId}-${span.spanId}-01`);
      expect(outgoing).not.toHaveProperty('tracestate');
    },
  );

  it('runWithTrace 안(비동기 포함)에서만 현재 trace가 보인다', async () => {
    const context = createTraceContext();
    expect(currentTrace()).toBeUndefined();

    await runWithTrace(context, async () => {
      await Promise.resolve();
      expect(currentTrace()).toBe(context);
    });

    expect(currentTrace()).toBeUndefined();
  });
});
