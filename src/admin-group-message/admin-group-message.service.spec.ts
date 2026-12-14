import { featurePolicyWith } from '../../test/fixtures/feature-policy.fixture';
import { randomUUID } from 'node:crypto';
import { createAppConfig } from '../../test/fixtures/app-config.fixture';
import {
  mockKakaoFetch,
  sentKakaoMessages,
} from '../../test/fixtures/kakao-fetch.fixture';
import { InternalCallError } from '../common/internal-http';
import { KakaoSenderProvider } from '../sms/kakao-sender.provider';
import type { GroupMessageJob } from './admin-group-message.schema';
import type { CreateGroupMessagePreview } from './admin-group-message.schema';
import { AdminGroupMessageService } from './admin-group-message.service';
import { AdminGroupMessageStore } from './admin-group-message.store';
import type {
  GroupKakaoTemplate,
  GroupMessageSender,
} from './group-message-sender.interface';

describe('AdminGroupMessageService processing safety', () => {
  const target = (status: GroupMessageJob['targets'][number]['status']) => ({
    targetId: `target-${status}`,
    applicationId: randomUUID(),
    participantId: 1,
    programType: 'STANDARD' as const,
    recipientPhone: '01012345678',
    content: '개별 안내',
    status,
    ...(status === 'SENDING'
      ? { attemptId: randomUUID(), attemptedAt: new Date().toISOString() }
      : {}),
    ...(status === 'ACCEPTED'
      ? {
          attemptId: randomUUID(),
          attemptedAt: new Date().toISOString(),
          groupId: 'group',
          messageId: 'message',
        }
      : {}),
  });
  const job = (targets: GroupMessageJob['targets']): GroupMessageJob => ({
    jobId: 'a'.repeat(64),
    previewId: randomUUID(),
    requesterUserId: 1,
    expoId: randomUUID(),
    targetFingerprint: 'b'.repeat(64),
    channel: 'SMS',
    status: 'RUNNING',
    createdAt: new Date().toISOString(),
    authorizedUntil: new Date(Date.now() + 60_000).toISOString(),
    targets,
  });

  const nameTemplate: GroupKakaoTemplate = {
    id: 'template',
    name: '안내',
    providerTemplateId: 'provider-template',
    content: '#{이름}님 안내',
    variableMapping: { name: '#{이름}' },
    fixedVariables: {},
  };

  function setup(
    record: GroupMessageJob,
    enabled = true,
    template: GroupKakaoTemplate = nameTemplate,
  ) {
    const save = jest.fn().mockResolvedValue(undefined);
    // 호출 시점 상태를 남긴다(처리 중 같은 객체를 계속 바꾸므로).
    const targetSnapshots: string[] = [];
    const saveTarget = jest
      .fn()
      .mockImplementation(
        (_jobId: string, _token: string, saved: { status: string }) => {
          targetSnapshots.push(saved.status);
          return Promise.resolve();
        },
      );
    const store = {
      claim: jest.fn().mockResolvedValue('lock'),
      getJob: jest.fn().mockResolvedValue(record),
      getJobForPreview: jest.fn().mockResolvedValue(undefined),
      getPreview: jest.fn().mockResolvedValue(undefined),
      createJob: jest.fn(),
      save,
      saveTarget,
      release: jest.fn().mockResolvedValue(undefined),
    };
    const featureState = jest.fn().mockResolvedValue(true);
    const send = jest.fn().mockResolvedValue({
      kind: 'accepted',
      groupId: 'new-group',
      messageId: 'new-message',
    });
    const delivery = jest
      .fn()
      .mockResolvedValue({ kind: 'delivered', code: '4000' });
    const sender: GroupMessageSender = {
      send,
      delivery,
    };
    const config = createAppConfig({
      adminGroupMessaging: {
        internalToken: 'g'.repeat(32),
        previewTtlSeconds: 1800,
        authorizationTtlSeconds: 300,
        retentionSeconds: 2592000,
        kakao: {
          enabled,
          pfId: 'pf-id',
          templates: [template],
        },
      },
    });
    return {
      store,
      sender,
      send,
      delivery,
      save,
      saveTarget,
      targetSnapshots,
      featureState,
      service: new AdminGroupMessageService(
        config,
        store as unknown as AdminGroupMessageStore,
        sender,
        new KakaoSenderProvider(config),
        featurePolicyWith(featureState),
      ),
    };
  }

  afterEach(() => jest.restoreAllMocks());

  describe('KAKAO job은 문자와 카톡을 둘 다 보낸다', () => {
    const kakaoJob = (fallbackToSms?: boolean): GroupMessageJob => ({
      ...job([
        {
          ...target('PENDING'),
          content: '김학생님 안내',
          templateVariables: { name: '김학생' },
        },
      ]),
      channel: 'KAKAO',
      templateId: 'template',
      fallbackToSms,
    });
    const savedTarget = (save: jest.Mock) =>
      (save.mock.calls as [GroupMessageJob][]).at(-1)?.[0].targets[0];

    it.each([undefined, false, true])(
      'fallbackToSms=%s여도 문자 접수·저장 뒤 같은 문구의 카톡(disableSms: true)을 한 건 보낸다',
      async (fallbackToSms) => {
        const record = kakaoJob(fallbackToSms);
        const { service, send, save, saveTarget } = setup(record);
        const fetch = mockKakaoFetch();

        await service.process(record.jobId);

        expect(send).toHaveBeenCalledTimes(1);
        const [[, sending]] = send.mock.calls as [
          GroupMessageJob,
          GroupMessageJob['targets'][number],
        ][];
        expect(sentKakaoMessages(fetch)).toEqual([
          {
            to: '01012345678',
            from: createAppConfig().sms.fromStandardNumber,
            text: '김학생님 안내',
            kakaoOptions: {
              pfId: 'pf-id',
              templateId: 'provider-template',
              variables: { '#{이름}': '김학생' },
              disableSms: true,
            },
            customFields: {
              jobId: record.jobId,
              targetId: sending.targetId,
              attemptId: sending.attemptId,
            },
          },
        ]);
        expect(saveTarget.mock.invocationCallOrder.at(-1)).toBeLessThan(
          fetch.mock.invocationCallOrder[0],
        );
        expect(savedTarget(save)).toMatchObject({
          status: 'ACCEPTED',
          messageId: 'new-message',
        });
      },
    );

    it.each(['failed', 'network-error'] as const)(
      '카톡이 실패해도(%s) 문자 기준으로 ACCEPTED다',
      async (outcome) => {
        const record = kakaoJob();
        const { service, save } = setup(record);
        mockKakaoFetch(outcome);

        await expect(service.process(record.jobId)).resolves.toBe(false);
        expect(savedTarget(save)).toMatchObject({
          status: 'ACCEPTED',
          messageId: 'new-message',
        });
      },
    );

    it.each([
      [{ kind: 'rejected', code: '3059' }, 'FAILED'],
      [{ kind: 'unknown' }, 'UNKNOWN'],
    ])(
      '문자가 실패하면(%o) 지금처럼 %s이고 카톡은 보내지 않는다',
      async (receipt, status) => {
        const record = kakaoJob();
        const { service, send, save } = setup(record);
        send.mockResolvedValue(receipt);
        const fetch = mockKakaoFetch();

        await service.process(record.jobId);

        expect(savedTarget(save)).toMatchObject({ status });
        expect(fetch).not.toHaveBeenCalled();
      },
    );

    it('받는 사람별 링크·신청 내역과 고정값을 카톡 변수에 넣는다', async () => {
      const content = '#{이름}님 #{신청내역}\nQR: #{URL}\n주차: #{주차장URL}';
      const text =
        '김학생님 1일차 오전\nQR: https://expo.example/qr/1\n주차: https://glink.kr/busy';
      const record: GroupMessageJob = {
        ...job([
          {
            ...target('PENDING'),
            content: text,
            templateVariables: {
              name: '김학생',
              applicationSummary: '1일차 오전',
              applicationUrl: 'https://expo.example/qr/1',
            },
          },
        ]),
        channel: 'KAKAO',
        templateId: 'template',
      };
      const { service, send } = setup(record, true, {
        ...nameTemplate,
        content,
        variableMapping: {
          name: '#{이름}',
          applicationSummary: '#{신청내역}',
          applicationUrl: '#{URL}',
        },
        fixedVariables: { '#{주차장URL}': 'https://glink.kr/busy' },
      });
      const fetch = mockKakaoFetch();

      await service.process(record.jobId);

      expect(send).toHaveBeenCalledTimes(1);
      expect(sentKakaoMessages(fetch)).toMatchObject([
        {
          text,
          kakaoOptions: {
            variables: {
              '#{이름}': '김학생',
              '#{신청내역}': '1일차 오전',
              '#{URL}': 'https://expo.example/qr/1',
              '#{주차장URL}': 'https://glink.kr/busy',
            },
          },
        },
      ]);
    });

    it('SMS job은 카톡을 보내지 않는다', async () => {
      const record = job([target('PENDING')]);
      const { service } = setup(record);
      const fetch = mockKakaoFetch();

      await service.process(record.jobId);

      expect(fetch).not.toHaveBeenCalled();
    });
  });

  it('marks an interrupted SENDING request unknown without sending again', async () => {
    const record = job([target('SENDING')]);
    const { service, save, send } = setup(record);
    await expect(service.process(record.jobId)).resolves.toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'ATTENTION',
        targets: [
          expect.objectContaining({
            status: 'UNKNOWN',
            failureReason: 'PROVIDER_ACCEPTANCE_UNKNOWN',
          }),
        ],
      }),
      'lock',
    );
  });

  it('여러 대상을 한 묶음으로 처리하며 대상마다 전체 job이 아니라 대상 1건만 저장한다', async () => {
    const targets = [1, 2, 3].map((n) => ({
      ...target('PENDING'),
      targetId: `target-${n}`,
    }));
    const record = job(targets);
    const { service, send, save, saveTarget, store, targetSnapshots } =
      setup(record);
    await expect(service.process(record.jobId)).resolves.toBe(false);
    expect(send).toHaveBeenCalledTimes(3);
    expect(store.getJob).toHaveBeenCalledTimes(1);
    // 대상마다 SENDING, 결과 두 번. 전체 저장은 묶음 끝에 한 번.
    expect(saveTarget).toHaveBeenCalledTimes(6);
    expect(save).toHaveBeenCalledTimes(1);
    const sendingOrder = saveTarget.mock.invocationCallOrder[0];
    expect(sendingOrder).toBeLessThan(send.mock.invocationCallOrder[0]);
    expect(targetSnapshots).toEqual(
      targets.flatMap(() => ['SENDING', 'ACCEPTED']),
    );
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'RUNNING',
        targets: [
          expect.objectContaining({ status: 'ACCEPTED' }),
          expect.objectContaining({ status: 'ACCEPTED' }),
          expect.objectContaining({ status: 'ACCEPTED' }),
        ],
      }),
      'lock',
    );
  });

  it('QUEUED job은 첫 발송 전에 RUNNING과 큐 위치를 한 번 저장한다', async () => {
    const record = { ...job([target('PENDING')]), status: 'QUEUED' as const };
    const { service, send, save } = setup(record);
    const statuses: string[] = [];
    save.mockImplementation((saved: GroupMessageJob) => {
      statuses.push(saved.status);
      return Promise.resolve();
    });

    await service.process(record.jobId);

    expect(statuses[0]).toBe('RUNNING');
    expect(save).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      'lock',
      expect.any(Number),
    );
    expect(save.mock.invocationCallOrder[0]).toBeLessThan(
      send.mock.invocationCallOrder[0],
    );
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('묶음 크기를 넘는 대기 대상은 남겨 두고 true를 돌려준다', async () => {
    const record = job(
      Array.from({ length: 25 }, (_, n) => ({
        ...target('PENDING'),
        targetId: `target-${n}`,
      })),
    );
    const { service, send } = setup(record);
    await expect(service.process(record.jobId)).resolves.toBe(true);
    expect(send).toHaveBeenCalledTimes(20);
  });

  it('sends pending targets before polling accepted targets', async () => {
    const record = job([target('ACCEPTED'), target('PENDING')]);
    const { service, send, delivery } = setup(record);
    await service.process(record.jobId);
    expect(send).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ targetId: 'target-PENDING' }),
    );
    expect(delivery).not.toHaveBeenCalled();
  });

  it('pauses pending work when the channel is disabled immediately before send', async () => {
    const record = {
      ...job([target('PENDING')]),
      channel: 'KAKAO' as const,
      templateId: 'template',
    };
    const { service, save, send } = setup(record, false);
    await service.process(record.jobId);
    expect(send).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'PAUSED',
        reason: 'CHANNEL_CONFIGURATION_UNAVAILABLE',
      }),
      'lock',
      0,
    );
  });

  describe('BULK_MESSAGE 기능 설정', () => {
    const authorization = (expoId: string) => ({
      requesterUserId: 1,
      expoId,
      targetFingerprint: 'b'.repeat(64),
      idempotencyKey: randomUUID(),
    });
    const previewFor = (expoId: string) => ({
      requesterUserId: 1,
      expoId,
      targetFingerprint: 'b'.repeat(64),
    });

    it('OFF면 첫 공급자 호출 전에 PAUSED(FEATURE_DISABLED)로 큐에서 뺀다', async () => {
      const record = job([target('PENDING')]);
      const { service, send, save, featureState } = setup(record);
      featureState.mockResolvedValue(false);

      await expect(service.process(record.jobId)).resolves.toBe(false);

      expect(featureState).toHaveBeenCalledWith(record.expoId, 'BULK_MESSAGE');
      expect(send).not.toHaveBeenCalled();
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'PAUSED',
          reason: 'FEATURE_DISABLED',
        }),
        'lock',
        0,
      );
      expect(record.targets[0].status).toBe('PENDING');
    });

    it('묶음마다 한 번 확인하고, 앞 묶음 발송 뒤 OFF면 다음 묶음은 보내지 않고 보낸 기록은 그대로 둔다', async () => {
      const record = job(
        Array.from({ length: 21 }, (_, index) => ({
          ...target('PENDING'),
          targetId: `target-${index}`,
        })),
      );
      const { service, send, save, featureState } = setup(record);
      featureState.mockResolvedValueOnce(true).mockResolvedValue(false);

      await expect(service.process(record.jobId)).resolves.toBe(true);
      await expect(service.process(record.jobId)).resolves.toBe(false);

      expect(featureState).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenCalledTimes(20);
      expect(
        record.targets.filter((item) => item.status === 'ACCEPTED'),
      ).toHaveLength(20);
      expect(record.targets[20].status).toBe('PENDING');
      expect(save).toHaveBeenLastCalledWith(
        expect.objectContaining({
          status: 'PAUSED',
          reason: 'FEATURE_DISABLED',
        }),
        'lock',
        0,
      );
    });

    it('정책 조회 장애면 보내지 않고 OFF로 확정하지 않은 채 5초 뒤 다시 보도록 큐에 남긴다', async () => {
      const record = job([target('PENDING')]);
      const { service, send, save, featureState } = setup(record);
      featureState.mockRejectedValue(
        new InternalCallError('expo responded 503', 503),
      );

      await expect(service.process(record.jobId)).resolves.toBe(false);

      expect(send).not.toHaveBeenCalled();
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'RUNNING',
          reason: 'FEATURE_POLICY_UNAVAILABLE',
        }),
        'lock',
        expect.any(Number),
      );
      const dueAt = (save.mock.calls as unknown[][])[0][2] as number;
      expect(dueAt).toBeGreaterThan(Date.now() + 4000);
    });

    it('정책 조회 중 코드 오류는 장애로 삼키지 않고 던진다', async () => {
      const record = job([target('PENDING')]);
      const { service, send, featureState } = setup(record);
      featureState.mockRejectedValue(new TypeError('bug'));

      await expect(service.process(record.jobId)).rejects.toBeInstanceOf(
        TypeError,
      );
      expect(send).not.toHaveBeenCalled();
    });

    it('승인 만료가 조회 장애 재시도의 상한이다', async () => {
      const record = {
        ...job([target('PENDING')]),
        authorizedUntil: new Date(Date.now() - 1).toISOString(),
      };
      const { service, send, save, featureState } = setup(record);

      await service.process(record.jobId);

      expect(featureState).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'AUTHORIZATION_EXPIRED' }),
        'lock',
        0,
      );
    });

    it('OFF여도 이미 접수한 대상의 결과 수집은 계속한다', async () => {
      const record = job([target('ACCEPTED')]);
      const { service, delivery, featureState } = setup(record);
      featureState.mockResolvedValue(false);

      await service.process(record.jobId);

      expect(featureState).not.toHaveBeenCalled();
      expect(delivery).toHaveBeenCalledTimes(1);
      expect(record.targets[0].status).toBe('DELIVERED');
    });

    it('OFF면 새 작업 생성을 409(FEATURE_DISABLED)로 막는다', async () => {
      const record = job([target('PENDING')]);
      const { service, store, featureState } = setup(record);
      featureState.mockResolvedValue(false);
      store.getPreview.mockResolvedValue(previewFor(record.expoId));

      const error = await service
        .execute(randomUUID(), authorization(record.expoId))
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({
        status: 409,
        response: { statusCode: 409, code: 'FEATURE_DISABLED' },
      });
      expect(store.createJob).not.toHaveBeenCalled();
    });

    it('OFF면 남은 대상이 있는 작업의 재개를 409로 막는다', async () => {
      const record = {
        ...job([target('PENDING')]),
        status: 'PAUSED' as const,
        reason: 'FEATURE_DISABLED',
      };
      const { service, store, featureState } = setup(record);
      featureState.mockResolvedValue(false);
      store.getJobForPreview.mockResolvedValue(record);

      await expect(
        service.execute(record.previewId, authorization(record.expoId)),
      ).rejects.toMatchObject({ status: 409 });
      expect(store.claim).not.toHaveBeenCalled();
    });

    it('OFF여도 끝난 작업의 멱등 재호출은 작업 응답을 그대로 준다', async () => {
      const record = job([target('ACCEPTED')]);
      const { service, store, featureState } = setup(record);
      featureState.mockResolvedValue(false);
      store.getJobForPreview.mockResolvedValue(record);

      await expect(
        service.execute(record.previewId, authorization(record.expoId)),
      ).resolves.toMatchObject({ jobId: record.jobId });
      expect(featureState).not.toHaveBeenCalled();
    });

    it('OFF여도 실패가 없는 작업의 재시도 호출은 작업 응답을 그대로 준다', async () => {
      const record = job([target('ACCEPTED')]);
      const { service, featureState } = setup(record);
      featureState.mockResolvedValue(false);

      await expect(
        service.retryFailures(record.jobId, authorization(record.expoId)),
      ).resolves.toMatchObject({ jobId: record.jobId });
      expect(featureState).not.toHaveBeenCalled();
    });

    it('정책 조회 장애면 작업 생성을 503, 없는 박람회면 404로 응답한다', async () => {
      const record = job([target('PENDING')]);
      const { service, store, featureState } = setup(record);
      store.getPreview.mockResolvedValue(previewFor(record.expoId));
      featureState.mockRejectedValueOnce(
        new InternalCallError('expo unreachable'),
      );
      await expect(
        service.execute(randomUUID(), authorization(record.expoId)),
      ).rejects.toMatchObject({ status: 503 });
      featureState.mockRejectedValueOnce(
        new InternalCallError('expo returned no BULK_MESSAGE feature'),
      );
      await expect(
        service.execute(randomUUID(), authorization(record.expoId)),
      ).rejects.toMatchObject({ status: 503 });
      featureState.mockRejectedValueOnce(
        new InternalCallError('expo responded 404', 404),
      );
      await expect(
        service.execute(randomUUID(), authorization(record.expoId)),
      ).rejects.toMatchObject({ status: 404 });
      expect(store.createJob).not.toHaveBeenCalled();
    });

    it('ON이면 PAUSED 작업을 명시적 실행으로 재개한다', async () => {
      const record = {
        ...job([target('PENDING')]),
        status: 'PAUSED' as const,
        reason: 'FEATURE_DISABLED',
      };
      const { service, store, save } = setup(record);
      store.getJobForPreview.mockResolvedValue(record);

      await service.execute(record.previewId, authorization(record.expoId));

      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'RUNNING', reason: undefined }),
        'lock',
        expect.any(Number),
      );
    });

    it('OFF면 실패 재시도를 409로 막는다', async () => {
      const record = job([target('FAILED')]);
      const { service, store, featureState } = setup(record);
      featureState.mockResolvedValue(false);

      await expect(
        service.retryFailures(record.jobId, authorization(record.expoId)),
      ).rejects.toMatchObject({ status: 409 });
      expect(store.claim).not.toHaveBeenCalled();
    });

    it('OFF여도 작업 조회는 막지 않는다', async () => {
      const record = job([target('PENDING')]);
      const { service, featureState } = setup(record);
      featureState.mockResolvedValue(false);

      await expect(
        service.getJob(record.jobId, {
          requesterUserId: 1,
          expoId: record.expoId,
        }),
      ).resolves.toMatchObject({ jobId: record.jobId });
      expect(featureState).not.toHaveBeenCalled();
    });
  });

  it('accepts 900 Unicode Kakao characters and rejects 1001 after substitution', async () => {
    // 미리보기는 준비용이라 BULK_MESSAGE를 조회하지 않는다(OFF여도 허용).
    const featureState = jest.fn().mockResolvedValue(false);
    const createPreview = jest.fn();
    const store = { createPreview };
    const sender: GroupMessageSender = {
      send: jest.fn(),
      delivery: jest.fn(),
    };
    const config = createAppConfig({
      adminGroupMessaging: {
        internalToken: 'g'.repeat(32),
        previewTtlSeconds: 1800,
        authorizationTtlSeconds: 300,
        retentionSeconds: 2592000,
        kakao: {
          enabled: true,
          pfId: 'pf-id',
          templates: [
            {
              id: 'template',
              name: '안내',
              providerTemplateId: 'provider-template',
              content: '#{이름}',
              variableMapping: { name: '#{이름}' },
              fixedVariables: {},
            },
          ],
        },
      },
    });
    const service = new AdminGroupMessageService(
      config,
      store as unknown as AdminGroupMessageStore,
      sender,
      new KakaoSenderProvider(config),
      featurePolicyWith(featureState),
    );
    const input = (content: string): CreateGroupMessagePreview => ({
      requesterUserId: 1,
      expoId: randomUUID(),
      requestId: randomUUID(),
      applicationCount: 1,
      targetFingerprint: 'c'.repeat(64),
      channel: 'KAKAO',
      templateId: 'template',
      fallbackToSms: false,
      targets: [
        {
          targetId: 'participant',
          applicationId: randomUUID(),
          participantId: 1,
          programType: 'STANDARD',
          recipientPhone: '01012345678',
          content,
          templateVariables: { name: content },
        },
      ],
    });
    const accepted = input('가'.repeat(900));
    createPreview.mockResolvedValue({
      ...accepted,
      previewId: randomUUID(),
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await expect(service.createPreview(accepted)).resolves.toBeDefined();
    await expect(
      service.createPreview(input('가'.repeat(1001))),
    ).rejects.toThrow('Kakao message exceeds 1000 characters');
    expect(featureState).not.toHaveBeenCalled();
  });
});
