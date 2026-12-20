import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import {
  defaultTextMapGetter,
  defaultTextMapSetter,
  ROOT_CONTEXT,
  type SpanContext,
  trace,
  TraceFlags,
} from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';

// traceparent·tracestate 해석과 직렬화는 OpenTelemetry의 W3C 전파기에 맡긴다. SDK는 쓰지 않는다.
const propagator = new W3CTraceContextPropagator();
const storage = new AsyncLocalStorage<SpanContext>();

/**
 * 들어온 헤더로 이 서비스의 span을 만든다. `traceparent`가 유효하면 같은 trace와 `tracestate`를 잇고,
 * 아니면 새 trace를 시작한다. span id는 항상 새로 만든다.
 */
export function createTraceContext(
  headers: Record<string, string | string[] | undefined> = {},
): SpanContext {
  const parent = trace.getSpanContext(
    propagator.extract(ROOT_CONTEXT, headers, defaultTextMapGetter),
  );
  return {
    traceId: parent?.traceId ?? randomBytes(16).toString('hex'),
    spanId: randomBytes(8).toString('hex'),
    // 최하위 비트(sampled)만 잇고 정의되지 않은 플래그는 0으로 보낸다(W3C trace-flags).
    traceFlags:
      parent === undefined || parent.traceFlags % 2 === 1
        ? TraceFlags.SAMPLED
        : TraceFlags.NONE,
    traceState: parent?.traceState,
  };
}

/** 하위 호출에 실을 `traceparent`(이 서비스의 span이 부모)와 이어 받은 `tracestate`. */
export function traceHeaders(span: SpanContext): Record<string, string> {
  const headers: Record<string, string> = {};
  propagator.inject(
    trace.setSpanContext(ROOT_CONTEXT, span),
    headers,
    defaultTextMapSetter,
  );
  return headers;
}

export function runWithTrace<T>(context: SpanContext, callback: () => T): T {
  return storage.run(context, callback);
}

export function currentTrace(): SpanContext | undefined {
  return storage.getStore();
}
