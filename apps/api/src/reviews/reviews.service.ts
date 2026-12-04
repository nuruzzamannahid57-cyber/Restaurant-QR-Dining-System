import { Inject, Injectable } from '@nestjs/common';
import { ApiError } from '../common/problem';
import { hasControlCharacter } from '../common/text';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { ReviewRow } from '../database/billing.types';
import { AdminActor } from '../floor/tables.service';
import { AuditService } from '../audit/audit.service';

export interface ReviewView {
  readonly id: string;
  readonly menuItemId: string | null;
  readonly rating: number;
  readonly comment: string | null;
  readonly customerName: string | null;
  readonly isAnonymous: boolean;
  readonly status: ReviewRow['status'];
  readonly moderationReason: string | null;
  readonly createdAt: string;
}

/**
 * Reviews and moderation.
 *
 * Guests may only review a dish **they ordered in their own session**, may only
 * read their own reviews, and never see another table's — the session token is the
 * authorization boundary for all three. Moderation is a staff action with its own
 * role check and audit entry, and only `PUBLISHED` reviews are ever served to the
 * public menu, so hiding a review removes it everywhere at once.
 */
@Injectable()
export class ReviewsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  async submit(
    sessionId: string,
    body: {
      menuItemId: string;
      rating: number;
      comment?: string | null;
      isAnonymous?: boolean;
      customerName?: string | null;
    },
  ): Promise<ReviewView> {
    const ordered = await this.sessionOrderedItem(sessionId, body.menuItemId);
    if (!ordered) {
      throw new ApiError(
        'REVIEW_NOT_ALLOWED',
        'You can only review a dish from your own table’s order.',
      );
    }

    const existing = await this.db.reviews.bySession(sessionId);
    if (existing.some((review) => review.menuItemId === body.menuItemId)) {
      throw new ApiError('REVIEW_ALREADY_SUBMITTED', 'You have already reviewed this dish.');
    }

    if (!Number.isInteger(body.rating) || body.rating < 1 || body.rating > 5) {
      throw new ApiError('VALIDATION_FAILED', 'A rating is a whole number from 1 to 5.');
    }

    const comment = body.comment?.trim() ?? null;
    if (comment && hasControlCharacter(comment)) {
      throw new ApiError('VALIDATION_FAILED', 'The comment contains control characters.');
    }

    const review = await this.db.reviews.create({
      type: 'DISH',
      menuItemId: body.menuItemId,
      staffId: null,
      tableId: ordered.tableId,
      sessionId,
      orderId: ordered.orderId,
      orderItemId: null,
      rating: body.rating,
      comment: comment ? comment.slice(0, 1000) : null,
      isAnonymous: body.isAnonymous ?? true,
      customerName:
        body.isAnonymous === false ? (body.customerName?.trim().slice(0, 60) ?? null) : null,
      status: 'PENDING',
      moderationReason: null,
      moderatedById: null,
      moderatedAt: null,
    });

    await this.audit.record({
      action: 'review.submitted',
      entity: 'Review',
      entityId: review.id,
      metadata: { menuItemId: body.menuItemId, rating: review.rating, tableId: ordered.tableId },
    });

    return this.toView(review);
  }

  /** The guest's own reviews — never another session's. */
  async mine(sessionId: string): Promise<ReviewView[]> {
    return (await this.db.reviews.bySession(sessionId)).map((review) => this.toView(review));
  }

  /** Reading a single review requires the same session that wrote it. */
  async forSession(reviewId: string, sessionId: string): Promise<ReviewView> {
    const review = await this.db.reviews.byId(reviewId);
    if (!review || review.sessionId !== sessionId) {
      throw new ApiError('NOT_FOUND', 'No such review.');
    }
    return this.toView(review);
  }

  /** Public: the menu shows published reviews only. */
  async publishedForMenuItem(menuItemId: string, limit = 20): Promise<ReviewView[]> {
    return (await this.db.reviews.listPublishedForMenuItem(menuItemId, Math.min(limit, 50))).map(
      (review) => this.toView(review),
    );
  }

  async moderationQueue(
    status: ReviewRow['status'] = 'PENDING',
    limit = 50,
  ): Promise<ReviewView[]> {
    return (await this.db.reviews.listByStatus(status, Math.min(limit, 100))).map((review) =>
      this.toView(review),
    );
  }

  async moderate(
    reviewId: string,
    body: { action: 'PUBLISH' | 'HIDE'; reason?: string | null },
    actor: AdminActor,
  ): Promise<ReviewView> {
    const review = await this.db.reviews.byId(reviewId);
    if (!review) throw new ApiError('NOT_FOUND', 'No such review.');
    if (review.status === 'PUBLISHED' && body.action === 'PUBLISH') {
      return this.toView(review);
    }

    const reason = body.reason?.trim() ?? null;
    if (reason && hasControlCharacter(reason)) {
      throw new ApiError('VALIDATION_FAILED', 'The reason contains control characters.');
    }

    const updated = await this.db.reviews.update(reviewId, {
      status: body.action === 'PUBLISH' ? 'PUBLISHED' : 'HIDDEN',
      moderationReason: reason,
      moderatedById: actor.id,
      moderatedAt: new Date(),
    });

    await this.audit.record({
      action: body.action === 'PUBLISH' ? 'review.published' : 'review.hidden',
      entity: 'Review',
      entityId: reviewId,
      before: { status: review.status },
      after: { status: updated.status },
      metadata: { reason },
      actorId: actor.id,
    });

    return this.toView(updated);
  }

  // ── helpers ───────────────────────────────────────────────────────────

  private async sessionOrderedItem(
    sessionId: string,
    menuItemId: string,
  ): Promise<{ tableId: string; orderId: string } | null> {
    const orders = await this.db.orders.bySession(sessionId);
    for (const order of orders) {
      if (order.status === 'CANCELLED') continue;
      if (
        order.items.some((item) => item.menuItemId === menuItemId && item.status !== 'CANCELLED')
      ) {
        return { tableId: order.tableId, orderId: order.id };
      }
    }
    return null;
  }

  toView(review: ReviewRow): ReviewView {
    return {
      id: review.id,
      menuItemId: review.menuItemId,
      rating: review.rating,
      comment: review.comment,
      customerName: review.isAnonymous ? null : review.customerName,
      isAnonymous: review.isAnonymous,
      status: review.status,
      moderationReason: review.moderationReason,
      createdAt: review.createdAt.toISOString(),
    };
  }
}
