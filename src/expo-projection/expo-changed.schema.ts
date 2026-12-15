import { z } from 'zod';
import { expoIdSchema } from '../common/expo-internal-api';

/** Expo가 지금 보내는 형식. 의미가 바뀌면 올라가므로 모르는 버전은 반영하지 않는다. */
export const SUPPORTED_SCHEMA_VERSION = 1;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const envelope = {
  schemaVersion: z.number().int(),
  eventId: z.string().min(1),
  version: z.number().int().nonnegative(),
  expoId: expoIdSchema,
};

// 이 서버가 읽는 필드만 받는다. 나머지(프로그램, 설명 등)는 zod가 버린다.
export const expoChangedEventSchema = z.discriminatedUnion('deleted', [
  z.object({ ...envelope, deleted: z.literal(true) }),
  z.object({
    ...envelope,
    deleted: z.literal(false),
    expo: z.object({
      title: z.string(),
      startedDay: day,
      finishedDay: day,
      deleting: z.boolean(),
      // Expo #287 이전 메시지에는 없다. 없거나 형식이 틀리면 저장하지 않고 기능 확인이 Expo를 동기 조회한다.
      // 틀린 features 때문에 회차·기간 반영까지 막지 않도록 이벤트 전체를 실패시키지 않는다.
      features: z
        .array(z.object({ key: z.string(), effectiveEnabled: z.boolean() }))
        .optional()
        .catch(undefined),
    }),
    preregisterSessions: z.array(
      z.object({ id: z.number().int(), title: z.string() }),
    ),
  }),
]);

export type ExpoChangedEvent = z.infer<typeof expoChangedEventSchema>;

/** Redis에 저장하는 박람회 한 건. */
export const projectedExpoSchema = z.object({
  expoId: expoIdSchema,
  title: z.string(),
  startedDay: day,
  finishedDay: day,
  deleting: z.boolean(),
  sessions: z.array(z.object({ id: z.number().int(), title: z.string() })),
  // 기능 key → effectiveEnabled. features가 없던 메시지로 저장한 박람회는 비어 있다.
  features: z.record(z.string(), z.boolean()).optional(),
});

export type ProjectedExpo = z.infer<typeof projectedExpoSchema>;
