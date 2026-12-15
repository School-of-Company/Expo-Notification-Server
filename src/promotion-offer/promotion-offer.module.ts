import { ExpoProjectionModule } from '../expo-projection/expo-projection.module';
import { ExpoFeaturePolicyProvider } from '../common/expo-feature-policy.provider';
import { Module } from '@nestjs/common';
import { PromotionSolapiProvider } from '../promotion/promotion-solapi.provider';
import { PromotionOfferApplicationProvider } from './promotion-offer-application.provider';
import { PromotionOfferStore } from './promotion-offer.store';
import { PromotionOfferService } from './promotion-offer.service';
import { PromotionOfferConsumer } from './promotion-offer.consumer';
import { PromotionOfferScheduler } from './promotion-offer.scheduler';
import {
  PromotionOfferController,
  PromotionOfferInternalGuard,
} from './promotion-offer.controller';

@Module({
  imports: [ExpoProjectionModule],
  controllers: [PromotionOfferController],
  providers: [
    PromotionOfferApplicationProvider,
    PromotionSolapiProvider,
    ExpoFeaturePolicyProvider,
    PromotionOfferStore,
    PromotionOfferService,
    PromotionOfferConsumer,
    PromotionOfferScheduler,
    PromotionOfferInternalGuard,
  ],
})
export class PromotionOfferModule {}
