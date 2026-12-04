import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { FloorModule } from '../floor/floor.module';
import {
  GuestReviewsController,
  PublicReviewsController,
  StaffReviewsController,
} from './reviews.controller';
import { ReviewsService } from './reviews.service';

@Module({
  imports: [AuditModule, FloorModule],
  controllers: [GuestReviewsController, PublicReviewsController, StaffReviewsController],
  providers: [ReviewsService],
  exports: [ReviewsService],
})
export class ReviewsModule {}
