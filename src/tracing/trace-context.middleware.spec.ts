import type { Request, Response } from 'express';
import { currentTrace } from './trace-context';
import { traceContextMiddleware } from './trace-context.middleware';

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const SPAN_ID = '00f067aa0ba902b7';

function run(traceparent?: string, tracestate?: string) {
  const setHeader = jest.fn();
  let seen = currentTrace();

  traceContextMiddleware(
    { headers: { traceparent, tracestate } } as unknown as Request,
    { setHeader } as unknown as Response,
    () => {
      seen = currentTrace();
    },
  );

  return { seen, setHeader };
}

describe('traceContextMiddleware', () => {
  it('게이트웨이가 넘긴 trace에 이어 붙고 X-Trace-Id를 응답에 싣는다', () => {
    const { seen, setHeader } = run(`00-${TRACE_ID}-${SPAN_ID}-01`);

    expect(seen?.traceId).toBe(TRACE_ID);
    expect(seen?.spanId).not.toBe(SPAN_ID);
    expect(setHeader).toHaveBeenCalledWith('X-Trace-Id', TRACE_ID);
  });

  it('게이트웨이가 넘긴 tracestate를 이어 받는다', () => {
    const { seen } = run(`00-${TRACE_ID}-${SPAN_ID}-01`, 'congo=t61rcWkgMzE');

    expect(seen?.traceState?.get('congo')).toBe('t61rcWkgMzE');
  });

  it('헤더가 없으면 trace를 새로 만들어 다음 핸들러에서 보이게 한다', () => {
    const { seen, setHeader } = run(undefined);

    expect(seen?.traceId).toMatch(/^[0-9a-f]{32}$/u);
    expect(setHeader).toHaveBeenCalledWith('X-Trace-Id', seen?.traceId);
  });
});
