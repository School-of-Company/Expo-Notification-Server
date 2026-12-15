import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { AppConfig } from '../config/app-config';
import { APP_CONFIG } from '../config/app-config.constants';
import { ExpoReadProvider } from '../expo-projection/expo-read.provider';
import { ExpoFeatureKey, fetchExpoFeatureEnabled } from './expo-internal-api';
import { InternalCallError } from './internal-http';

/**
 * 발송 직전 박람회 기능 확인. `expo.expo.changed` 프로젝션의 effectiveEnabled를 먼저 읽고(Expo #287),
 * 프로젝션이 꺼져 있거나 박람회·기능 값이 없거나 읽기에 실패하면 로그를 남기고 Expo를 동기 조회한다. 캐시는 쓰지 않는다.
 * 동기 조회 실패·구형 응답은 `InternalCallError`로 던진다. 기본 ON/OFF로 대체하지 않는다. 404면 `status`가 404다.
 */
@Injectable()
export class ExpoFeaturePolicyProvider implements OnModuleInit {
  private readonly logger = new Logger(ExpoFeaturePolicyProvider.name);
  // 미스 로그는 박람회마다 한 번만 남긴다. shortcut: 가득 차면 비우고 다시 센다, 박람회 수가 늘면 LRU로 바꾼다.
  private readonly missLogged = new Set<string>();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly expos: ExpoReadProvider,
  ) {}

  // `expo`는 설정상 선택이라(배포 환경 설정이 저장소 밖에 있다) 부팅을 막지 않는다. 대신 모든 자동 알림·단체 발송이
  // 정책 조회 장애(503·재시도)가 된다는 것을 부팅 시점에 드러낸다.
  onModuleInit(): void {
    if (!this.config.expo)
      this.logger.warn(
        'expo 설정이 없어 기능 정책을 조회할 수 없다: 자동 알림·단체 발송은 조회 장애(503·재시도)로 처리된다',
      );
  }

  async enabled(expoId: string, key: ExpoFeatureKey): Promise<boolean> {
    const projected = await this.expos
      .projectedFeature(expoId, key)
      .catch((error) => {
        this.logger.warn(
          `기능 프로젝션 조회 실패: expoId=${expoId}, key=${key}`,
          error instanceof Error ? error.message : undefined,
        );
        return undefined;
      });
    if (projected !== undefined) return projected;
    if (this.config.expoProjection.enabled && !this.missLogged.has(expoId)) {
      if (this.missLogged.size >= 1000) this.missLogged.clear();
      this.missLogged.add(expoId);
      this.logger.log(
        `기능 프로젝션에 없어 Expo 조회: expoId=${expoId}, key=${key}`,
      );
    }
    if (!this.config.expo) throw new InternalCallError('expo not configured');
    return fetchExpoFeatureEnabled(this.config.expo, expoId, key);
  }

  /** 조회 장애(`InternalCallError`)면 undefined. 그 밖의 오류(코드 버그)는 그대로 던진다. */
  async enabledOrUnavailable(
    expoId: string,
    key: ExpoFeatureKey,
  ): Promise<boolean | undefined> {
    try {
      return await this.enabled(expoId, key);
    } catch (error) {
      if (error instanceof InternalCallError) return undefined;
      throw error;
    }
  }
}
