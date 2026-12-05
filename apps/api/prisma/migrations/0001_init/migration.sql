-- Restaurant QR Dining System — initial migration (step 3 foundation).
--
-- Hand-written because the Prisma engine binaries cannot be downloaded in the
-- build sandbox; it mirrors apps/api/prisma/schema.prisma exactly. Regenerate
-- with `prisma migrate diff --from-empty --to-schema-datamodel` when the engine
-- is reachable, and diff the two before the first production deploy.

-- CreateEnum
CREATE TYPE "Role" AS ENUM (
  'ADMIN',
  'CASHIER',
  'WAITER',
  'KITCHEN'
);
-- CreateEnum
CREATE TYPE "TableStatus" AS ENUM (
  'FREE',
  'OCCUPIED',
  'BOOKED',
  'BILL_REQUESTED',
  'PAYING'
);
-- CreateEnum
CREATE TYPE "SessionStatus" AS ENUM (
  'ACTIVE',
  'CLOSED',
  'EXPIRED'
);
-- CreateEnum
CREATE TYPE "SessionOrigin" AS ENUM (
  'STAFF_OPEN',
  'GUEST_PIN'
);
-- CreateEnum
CREATE TYPE "ActivationOutcome" AS ENUM (
  'SUCCESS',
  'WRONG_PIN',
  'EXPIRED_PIN',
  'ALREADY_USED',
  'LOCKED',
  'RATE_LIMITED'
);
-- CreateEnum
CREATE TYPE "TrafficSource" AS ENUM (
  'VENUE',
  'OFF_SITE'
);
-- CreateEnum
CREATE TYPE "SeatingBudgetKey" AS ENUM (
  'IP_ADDRESS',
  'DEVICE_TABLE'
);
-- CreateEnum
CREATE TYPE "SeatingRequestStatus" AS ENUM (
  'PENDING',
  'APPROVED',
  'DECLINED',
  'EXPIRED',
  'CANCELLED'
);
-- CreateEnum
CREATE TYPE "UploadStatus" AS ENUM (
  'PENDING',
  'SCANNING',
  'CLEAN',
  'QUARANTINED',
  'REJECTED'
);
-- CreateEnum
CREATE TYPE "UploadPurpose" AS ENUM (
  'MENU_ITEM',
  'CATEGORY',
  'RESTAURANT_LOGO'
);
-- CreateEnum
CREATE TYPE "RefundStatus" AS ENUM (
  'REQUESTED',
  'APPROVED',
  'REJECTED',
  'PROCESSED'
);
-- CreateEnum
CREATE TYPE "ReconciliationStatus" AS ENUM (
  'RUNNING',
  'MATCHED',
  'MISMATCH',
  'FAILED'
);
-- CreateEnum
CREATE TYPE "Station" AS ENUM (
  'MAIN',
  'GRILL',
  'FRYER',
  'DRINKS',
  'DESSERT'
);
-- CreateEnum
CREATE TYPE "BookingStatus" AS ENUM (
  'BOOKED',
  'SEATED',
  'CANCELLED',
  'COMPLETED',
  'NO_SHOW'
);
-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM (
  'PLACED',
  'ACCEPTED',
  'COOKING',
  'READY',
  'SERVED',
  'CANCELLED'
);
-- CreateEnum
CREATE TYPE "WaiterCallReason" AS ENUM (
  'WATER',
  'HELP',
  'BILL',
  'OTHER'
);
-- CreateEnum
CREATE TYPE "WaiterCallStatus" AS ENUM (
  'PENDING',
  'ACKNOWLEDGED',
  'DONE',
  'CANCELLED'
);
-- CreateEnum
CREATE TYPE "BillStatus" AS ENUM (
  'OPEN',
  'REQUESTED',
  'PARTIALLY_PAID',
  'PAID',
  'VOID'
);
-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM (
  'BKASH',
  'NAGAD',
  'ROCKET',
  'BANK',
  'CARD',
  'CASH'
);
-- CreateEnum
CREATE TYPE "PaymentGateway" AS ENUM (
  'SSLCOMMERZ',
  'AAMARPAY',
  'MOCK',
  'NONE'
);
-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM (
  'INITIATED',
  'PENDING',
  'SUCCESS',
  'FAILED',
  'CANCELLED',
  'REFUNDED'
);
-- CreateEnum
CREATE TYPE "SplitType" AS ENUM (
  'NONE',
  'ITEMS',
  'EQUAL'
);
-- CreateEnum
CREATE TYPE "ReviewType" AS ENUM (
  'DISH',
  'RESTAURANT',
  'STAFF'
);
-- CreateEnum
CREATE TYPE "ReviewStatus" AS ENUM (
  'PUBLISHED',
  'HIDDEN',
  'PENDING'
);
-- CreateEnum
CREATE TYPE "GameRoomStatus" AS ENUM (
  'OPEN',
  'IN_PROGRESS',
  'FINISHED',
  'CLOSED'
);
-- CreateEnum
CREATE TYPE "GamePlayerResult" AS ENUM (
  'NONE',
  'WIN',
  'LOSS',
  'DRAW'
);
-- CreateEnum
CREATE TYPE "DiscountType" AS ENUM (
  'PERCENT',
  'FLAT'
);
-- CreateEnum
CREATE TYPE "EmailStatus" AS ENUM (
  'QUEUED',
  'SENT',
  'FAILED'
);

-- CreateTable
CREATE TABLE "users" (
  "id" UUID NOT NULL,
  "email" TEXT NOT NULL,
  "password_hash" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "phone" TEXT,
  "role" "Role" NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "password_changed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_login_at" TIMESTAMP(3),
  "failed_login_count" INTEGER NOT NULL DEFAULT 0,
  "locked_until" TIMESTAMP(3),
  "mfa_enabled" BOOLEAN NOT NULL DEFAULT false,
  "mfa_required" BOOLEAN NOT NULL DEFAULT true,
  "mfa_secret_encrypted" TEXT,
  "mfa_enrolled_at" TIMESTAMP(3),
  "mfa_last_used_at" TIMESTAMP(3),
  "mfa_last_used_step" INTEGER,
  "mfa_grace_ends_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("id"),
  UNIQUE ("email")
);
CREATE INDEX "users_role_is_active_idx" ON "users"("role", "is_active");

-- CreateTable
CREATE TABLE "mfa_recovery_codes" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "code_hash" TEXT NOT NULL,
  "used_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("id")
);
CREATE INDEX "mfa_recovery_codes_user_id_used_at_idx" ON "mfa_recovery_codes"("user_id", "used_at");

-- CreateTable
CREATE TABLE "refresh_tokens" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "token_hash" TEXT NOT NULL,
  "family_id" TEXT NOT NULL,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "last_used_at" TIMESTAMP(3),
  "revoked_at" TIMESTAMP(3),
  "revoked_reason" TEXT,
  "user_agent" TEXT,
  "ip" TEXT,
  "device_label" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("id"),
  UNIQUE ("token_hash")
);
CREATE INDEX "refresh_tokens_user_id_revoked_at_idx" ON "refresh_tokens"("user_id", "revoked_at");
CREATE INDEX "refresh_tokens_family_id_idx" ON "refresh_tokens"("family_id");

-- CreateTable
CREATE TABLE "audit_logs" (
  "id" UUID NOT NULL,
  "seq" BIGSERIAL,
  "user_id" UUID,
  "actor_type" TEXT NOT NULL DEFAULT 'STAFF',
  "action" TEXT NOT NULL,
  "entity" TEXT NOT NULL,
  "entity_id" TEXT,
  "before" JSONB,
  "after" JSONB,
  "metadata" JSONB,
  "ip" TEXT,
  "user_agent" TEXT,
  "request_id" TEXT,
  "prev_hash" TEXT,
  "hash" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("id"),
  UNIQUE ("seq")
);
CREATE INDEX "audit_logs_entity_entity_id_idx" ON "audit_logs"("entity", "entity_id");
CREATE INDEX "audit_logs_user_id_created_at_idx" ON "audit_logs"("user_id", "created_at");
CREATE INDEX "audit_logs_action_created_at_idx" ON "audit_logs"("action", "created_at");

-- CreateTable
CREATE TABLE "restaurant_settings" (
  "id" INTEGER NOT NULL DEFAULT 1,
  "name_en" TEXT NOT NULL,
  "name_bn" TEXT NOT NULL,
  "address_en" TEXT,
  "address_bn" TEXT,
  "phone" TEXT,
  "email" TEXT,
  "logo_url" TEXT,
  "currency" TEXT NOT NULL DEFAULT 'BDT',
  "vat_percent" DECIMAL(5,2) NOT NULL DEFAULT 0,
  "service_charge_percent" DECIMAL(5,2) NOT NULL DEFAULT 0,
  "wifi_ssid" TEXT,
  "wifi_password" TEXT,
  "wifi_security" TEXT NOT NULL DEFAULT 'WPA',
  "wifi_hidden" BOOLEAN NOT NULL DEFAULT false,
  "games_enabled" BOOLEAN NOT NULL DEFAULT true,
  "game_prizes_enabled" BOOLEAN NOT NULL DEFAULT false,
  "game_prize_wins_per_day" INTEGER NOT NULL DEFAULT 1,
  "game_prize_discount_type" "DiscountType" NOT NULL DEFAULT 'PERCENT',
  "game_prize_discount_value" DECIMAL(10,2) NOT NULL DEFAULT 10.00,
  "game_prize_min_bill_amount" DECIMAL(12,2) NOT NULL DEFAULT 500.00,
  "game_prize_max_discount_amount" DECIMAL(12,2) NOT NULL DEFAULT 200.00,
  "game_prize_daily_budget_count" INTEGER NOT NULL DEFAULT 20,
  "game_prize_daily_budget_amount" DECIMAL(12,2) NOT NULL DEFAULT 2000.00,
  "game_prize_budget_alert_percent" INTEGER NOT NULL DEFAULT 80,
  "reviews_auto_publish" BOOLEAN NOT NULL DEFAULT true,
  "session_ttl_minutes" INTEGER NOT NULL DEFAULT 240,
  "booking_auto_release_minutes" INTEGER NOT NULL DEFAULT 15,
  "kitchen_parallel_slots" INTEGER NOT NULL DEFAULT 3,
  "allow_staff_open_table" BOOLEAN NOT NULL DEFAULT true,
  "allow_guest_pin_activation" BOOLEAN NOT NULL DEFAULT true,
  "pin_ttl_minutes" INTEGER NOT NULL DEFAULT 15,
  "seating_request_cooldown_seconds" INTEGER NOT NULL DEFAULT 120,
  "seating_request_ttl_minutes" INTEGER NOT NULL DEFAULT 10,
  "seating_request_ip_strike_limit" INTEGER NOT NULL DEFAULT 3,
  "seating_request_ip_block_minutes" INTEGER NOT NULL DEFAULT 60,
  "venue_ip_ranges" TEXT[] NOT NULL DEFAULT '{}',
  "trusted_proxy_hops" INTEGER NOT NULL DEFAULT 1,
  "activation_max_attempts_per_ip" INTEGER NOT NULL DEFAULT 10,
  "activation_table_lock_minutes" INTEGER NOT NULL DEFAULT 5,
  "activation_backoff_base_seconds" INTEGER NOT NULL DEFAULT 2,
  "mfa_enrolment_grace_hours" INTEGER NOT NULL DEFAULT 72,
  "large_cash_mfa_threshold" DECIMAL(12,2) NOT NULL DEFAULT 5000,
  "dual_control_refund_threshold" DECIMAL(12,2) NOT NULL DEFAULT 2000,
  "max_payment_attempts_per_session" INTEGER NOT NULL DEFAULT 5,
  "verified_domain" TEXT,
  "allowed_payment_hosts" TEXT[] NOT NULL DEFAULT '{}',
  "admin_ip_allowlist" TEXT[] NOT NULL DEFAULT '{}',
  "session_retention_days" INTEGER NOT NULL DEFAULT 90,
  "bill_email_retention_days" INTEGER NOT NULL DEFAULT 365,
  "cash_timeout_minutes" INTEGER NOT NULL DEFAULT 10,
  "station_capacity" JSONB,
  "prep_window_days" INTEGER NOT NULL DEFAULT 14,
  "updated_at" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tables" (
  "id" UUID NOT NULL,
  "number" INTEGER NOT NULL,
  "label" TEXT,
  "token" TEXT NOT NULL,
  "token_issued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "token_revoked_at" TIMESTAMP(3),
  "activation_fail_count" INTEGER NOT NULL DEFAULT 0,
  "activation_locked_until" TIMESTAMP(3),
  "status" "TableStatus" NOT NULL DEFAULT 'FREE',
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("id"),
  UNIQUE ("number"),
  UNIQUE ("token")
);
CREATE INDEX "tables_status_idx" ON "tables"("status");

-- CreateTable
CREATE TABLE "table_sessions" (
  "id" UUID NOT NULL,
  "table_id" UUID NOT NULL,
  "status" "SessionStatus" NOT NULL DEFAULT 'ACTIVE',
  "origin" "SessionOrigin" NOT NULL DEFAULT 'GUEST_PIN',
  "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "closed_at" TIMESTAMP(3),
  "client_token_hash" TEXT,
  "client_token_expires_at" TIMESTAMP(3),
  "activation_pin_hash" TEXT,
  "activation_pin_expires_at" TIMESTAMP(3),
  "activation_pin_used_at" TIMESTAMP(3),
  "activation_pin_issued_by_id" UUID,
  "activated_at" TIMESTAMP(3),
  "activated_by_id" UUID,
  "activation_ip_hash" TEXT,
  "device_fingerprint" TEXT,
  PRIMARY KEY ("id"),
  UNIQUE ("client_token_hash")
);
CREATE INDEX "table_sessions_table_id_status_idx" ON "table_sessions"("table_id", "status");
CREATE INDEX "table_sessions_status_expires_at_idx" ON "table_sessions"("status", "expires_at");
CREATE INDEX "table_sessions_client_token_expires_at_idx" ON "table_sessions"("client_token_expires_at");

-- CreateTable
CREATE TABLE "bookings" (
  "id" UUID NOT NULL,
  "table_id" UUID NOT NULL,
  "customer_name" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "party_size" INTEGER NOT NULL DEFAULT 2,
  "booked_for" TIMESTAMP(3) NOT NULL,
  "duration_minutes" INTEGER NOT NULL DEFAULT 90,
  "status" "BookingStatus" NOT NULL DEFAULT 'BOOKED',
  "notes" TEXT,
  "auto_release_at" TIMESTAMP(3) NOT NULL,
  "created_by_id" UUID,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("id")
);
CREATE INDEX "bookings_table_id_booked_for_idx" ON "bookings"("table_id", "booked_for");
CREATE INDEX "bookings_status_auto_release_at_idx" ON "bookings"("status", "auto_release_at");

-- CreateTable
CREATE TABLE "activation_attempts" (
  "id" UUID NOT NULL,
  "table_id" UUID NOT NULL,
  "session_id" UUID,
  "ip_hash" TEXT NOT NULL,
  "device_hash" TEXT,
  "outcome" "ActivationOutcome" NOT NULL,
  "source" "TrafficSource" NOT NULL DEFAULT 'OFF_SITE',
  "budget_key_hash" TEXT,
  "backoff_seconds" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("id")
);
CREATE INDEX "activation_attempts_table_id_created_at_idx" ON "activation_attempts"("table_id", "created_at");
CREATE INDEX "activation_attempts_ip_hash_created_at_idx" ON "activation_attempts"("ip_hash", "created_at");
CREATE INDEX "activation_attempts_device_hash_created_at_idx" ON "activation_attempts"("device_hash", "created_at");

-- CreateTable
CREATE TABLE "seating_requests" (
  "id" UUID NOT NULL,
  "table_id" UUID NOT NULL,
  "session_id" UUID,
  "status" "SeatingRequestStatus" NOT NULL DEFAULT 'PENDING',
  "party_size" INTEGER,
  "note" TEXT,
  "source" "TrafficSource" NOT NULL DEFAULT 'OFF_SITE',
  "ip_hash" TEXT,
  "device_fingerprint" TEXT,
  "budget_key_hash" TEXT,
  "resolved_by_id" UUID,
  "resolved_at" TIMESTAMP(3),
  "expires_at" TIMESTAMP(3) NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("id")
);
CREATE INDEX "seating_requests_table_id_created_at_idx" ON "seating_requests"("table_id", "created_at");
CREATE INDEX "seating_requests_status_expires_at_idx" ON "seating_requests"("status", "expires_at");
CREATE INDEX "seating_requests_ip_hash_status_created_at_idx" ON "seating_requests"("ip_hash", "status", "created_at");
CREATE INDEX "seating_requests_status_source_created_at_idx" ON "seating_requests"("status", "source", "created_at");
CREATE INDEX "seating_requests_budget_key_hash_created_at_idx" ON "seating_requests"("budget_key_hash", "created_at");

-- CreateTable
CREATE TABLE "seating_request_budgets" (
  "id" UUID NOT NULL,
  "keyType" "SeatingBudgetKey" NOT NULL,
  "key_hash" TEXT NOT NULL,
  "table_id" UUID,
  "label" TEXT,
  "declined_count" INTEGER NOT NULL DEFAULT 0,
  "expired_count" INTEGER NOT NULL DEFAULT 0,
  "approved_count" INTEGER NOT NULL DEFAULT 0,
  "blocked_until" TIMESTAMP(3),
  "block_reason" TEXT,
  "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "seating_request_budgets_keyType_key_hash_key" UNIQUE ("keyType", "key_hash")
);
CREATE INDEX "seating_request_budgets_blocked_until_idx" ON "seating_request_budgets"("blocked_until");

-- CreateTable
CREATE TABLE "categories" (
  "id" UUID NOT NULL,
  "name_en" TEXT NOT NULL,
  "name_bn" TEXT NOT NULL,
  "description_en" TEXT,
  "description_bn" TEXT,
  "image_url" TEXT,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "menu_items" (
  "id" UUID NOT NULL,
  "category_id" UUID NOT NULL,
  "name_en" TEXT NOT NULL,
  "name_bn" TEXT NOT NULL,
  "description_en" TEXT,
  "description_bn" TEXT,
  "price" DECIMAL(10,2) NOT NULL,
  "image_url" TEXT,
  "prep_time_minutes" INTEGER NOT NULL DEFAULT 15,
  "station" "Station" NOT NULL DEFAULT 'MAIN',
  "is_veg" BOOLEAN NOT NULL DEFAULT true,
  "is_available" BOOLEAN NOT NULL DEFAULT true,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "available_from" TEXT,
  "available_to" TEXT,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "avg_rating" DECIMAL(3,2) NOT NULL DEFAULT 0,
  "review_count" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("id")
);
CREATE INDEX "menu_items_category_id_is_active_is_available_idx" ON "menu_items"("category_id", "is_active", "is_available");

-- CreateTable
CREATE TABLE "spicy_options" (
  "id" UUID NOT NULL,
  "menu_item_id" UUID NOT NULL,
  "name_en" TEXT NOT NULL,
  "name_bn" TEXT NOT NULL,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "is_default" BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY ("id")
);
CREATE INDEX "spicy_options_menu_item_id_idx" ON "spicy_options"("menu_item_id");

-- CreateTable
CREATE TABLE "add_ons" (
  "id" UUID NOT NULL,
  "name_en" TEXT NOT NULL,
  "name_bn" TEXT NOT NULL,
  "price" DECIMAL(10,2) NOT NULL,
  "is_available" BOOLEAN NOT NULL DEFAULT true,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "menu_item_add_ons" (
  "menu_item_id" UUID NOT NULL,
  "add_on_id" UUID NOT NULL,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("menu_item_id", "add_on_id")
);

-- CreateTable
CREATE TABLE "orders" (
  "id" UUID NOT NULL,
  "order_number" INTEGER NOT NULL,
  "business_date" TIMESTAMP(3) NOT NULL,
  "table_id" UUID NOT NULL,
  "session_id" UUID NOT NULL,
  "round_number" INTEGER NOT NULL DEFAULT 1,
  "status" "OrderStatus" NOT NULL DEFAULT 'PLACED',
  "notes" TEXT,
  "estimated_minutes" INTEGER,
  "estimated_ready_at" TIMESTAMP(3),
  "placed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "accepted_at" TIMESTAMP(3),
  "cooking_at" TIMESTAMP(3),
  "ready_at" TIMESTAMP(3),
  "served_at" TIMESTAMP(3),
  "cancelled_at" TIMESTAMP(3),
  "cancel_reason" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "orders_business_date_order_number_key" UNIQUE ("business_date", "order_number")
);
CREATE INDEX "orders_status_placed_at_idx" ON "orders"("status", "placed_at");
CREATE INDEX "orders_session_id_idx" ON "orders"("session_id");

-- CreateTable
CREATE TABLE "order_items" (
  "id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "menu_item_id" UUID NOT NULL,
  "name_en_snapshot" TEXT NOT NULL,
  "name_bn_snapshot" TEXT,
  "unit_price" DECIMAL(10,2) NOT NULL,
  "quantity" INTEGER NOT NULL,
  "spicy_option_id" UUID,
  "spicy_label_snapshot" TEXT,
  "special_note" TEXT,
  "status" "OrderStatus" NOT NULL DEFAULT 'PLACED',
  "estimated_minutes" INTEGER,
  "estimated_ready_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("id")
);
CREATE INDEX "order_items_order_id_idx" ON "order_items"("order_id");
CREATE INDEX "order_items_status_idx" ON "order_items"("status");

-- CreateTable
CREATE TABLE "order_item_add_ons" (
  "id" UUID NOT NULL,
  "order_item_id" UUID NOT NULL,
  "add_on_id" UUID,
  "name_en_snapshot" TEXT NOT NULL,
  "name_bn_snapshot" TEXT,
  "unit_price" DECIMAL(10,2) NOT NULL,
  "quantity" INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY ("id")
);
CREATE INDEX "order_item_add_ons_order_item_id_idx" ON "order_item_add_ons"("order_item_id");

-- CreateTable
CREATE TABLE "order_status_events" (
  "id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "order_item_id" UUID,
  "from_status" "OrderStatus",
  "to_status" "OrderStatus" NOT NULL,
  "changed_by_id" UUID,
  "note" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("id")
);
CREATE INDEX "order_status_events_order_id_idx" ON "order_status_events"("order_id");
CREATE INDEX "order_status_events_order_item_id_idx" ON "order_status_events"("order_item_id");

-- CreateTable
CREATE TABLE "waiter_calls" (
  "id" UUID NOT NULL,
  "table_id" UUID NOT NULL,
  "session_id" UUID NOT NULL,
  "reason" "WaiterCallReason" NOT NULL,
  "note" TEXT,
  "status" "WaiterCallStatus" NOT NULL DEFAULT 'PENDING',
  "acked_by_id" UUID,
  "acked_at" TIMESTAMP(3),
  "done_by_id" UUID,
  "done_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("id")
);
CREATE INDEX "waiter_calls_status_created_at_idx" ON "waiter_calls"("status", "created_at");
CREATE INDEX "waiter_calls_session_id_created_at_idx" ON "waiter_calls"("session_id", "created_at");

-- CreateTable
CREATE TABLE "bills" (
  "id" UUID NOT NULL,
  "session_id" UUID NOT NULL,
  "table_id" UUID NOT NULL,
  "status" "BillStatus" NOT NULL DEFAULT 'OPEN',
  "subtotal" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "vat_percent" DECIMAL(5,2) NOT NULL DEFAULT 0,
  "vat_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "service_charge_percent" DECIMAL(5,2) NOT NULL DEFAULT 0,
  "service_charge_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "discount_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "discount_note" TEXT,
  "discount_approved_by_id" UUID,
  "discount_second_approver_id" UUID,
  "total" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "coupon_id" UUID,
  "amount_paid" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "requested_at" TIMESTAMP(3),
  "paid_at" TIMESTAMP(3),
  "closed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("id"),
  UNIQUE ("session_id")
);
CREATE INDEX "bills_table_id_status_idx" ON "bills"("table_id", "status");

-- CreateTable
CREATE TABLE "payments" (
  "id" UUID NOT NULL,
  "bill_id" UUID NOT NULL,
  "session_id" UUID NOT NULL,
  "method" "PaymentMethod" NOT NULL,
  "gateway" "PaymentGateway" NOT NULL DEFAULT 'NONE',
  "status" "PaymentStatus" NOT NULL DEFAULT 'INITIATED',
  "amount" DECIMAL(12,2) NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'BDT',
  "idempotency_key" TEXT NOT NULL,
  "gateway_transaction_id" TEXT,
  "gateway_reference" TEXT,
  "gateway_payload" JSONB,
  "failure_reason" TEXT,
  "split_type" "SplitType" NOT NULL DEFAULT 'NONE',
  "split_share_index" INTEGER,
  "split_share_count" INTEGER,
  "confirmed_by_id" UUID,
  "confirmed_at" TIMESTAMP(3),
  "paid_at" TIMESTAMP(3),
  "expires_at" TIMESTAMP(3),
  "cancelled_at" TIMESTAMP(3),
  "cancel_reason" TEXT,
  "step_up_verified" BOOLEAN NOT NULL DEFAULT false,
  "attempt_number" INTEGER NOT NULL DEFAULT 1,
  "gateway_amount" DECIMAL(12,2),
  "gateway_currency" TEXT,
  "amount_matches" BOOLEAN,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("id"),
  UNIQUE ("idempotency_key"),
  CONSTRAINT "payments_gateway_gateway_transaction_id_key" UNIQUE ("gateway", "gateway_transaction_id")
);
CREATE INDEX "payments_bill_id_status_idx" ON "payments"("bill_id", "status");
CREATE INDEX "payments_session_id_idx" ON "payments"("session_id");
CREATE INDEX "payments_status_expires_at_idx" ON "payments"("status", "expires_at");
CREATE INDEX "payments_status_method_idx" ON "payments"("status", "method");

-- CreateTable
CREATE TABLE "payment_items" (
  "id" UUID NOT NULL,
  "payment_id" UUID NOT NULL,
  "order_item_id" UUID NOT NULL,
  "quantity" INTEGER NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  PRIMARY KEY ("id")
);
CREATE INDEX "payment_items_payment_id_idx" ON "payment_items"("payment_id");
CREATE INDEX "payment_items_order_item_id_idx" ON "payment_items"("order_item_id");

-- CreateTable
CREATE TABLE "bill_emails" (
  "id" UUID NOT NULL,
  "bill_id" UUID NOT NULL,
  "session_id" UUID,
  "device_key" TEXT,
  "email" TEXT NOT NULL,
  "status" "EmailStatus" NOT NULL DEFAULT 'QUEUED',
  "provider" TEXT,
  "provider_message_id" TEXT,
  "consent_at" TIMESTAMP(3),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "next_attempt_at" TIMESTAMP(3),
  "error" TEXT,
  "sent_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("id")
);
CREATE INDEX "bill_emails_bill_id_idx" ON "bill_emails"("bill_id");
CREATE INDEX "bill_emails_session_id_idx" ON "bill_emails"("session_id");
CREATE INDEX "bill_emails_status_next_attempt_at_idx" ON "bill_emails"("status", "next_attempt_at");

-- CreateTable
CREATE TABLE "reviews" (
  "id" UUID NOT NULL,
  "type" "ReviewType" NOT NULL,
  "menu_item_id" UUID,
  "staff_id" UUID,
  "table_id" UUID,
  "session_id" UUID,
  "order_id" UUID,
  "order_item_id" UUID,
  "rating" INTEGER NOT NULL,
  "comment" TEXT,
  "is_anonymous" BOOLEAN NOT NULL DEFAULT true,
  "customer_name" TEXT,
  "status" "ReviewStatus" NOT NULL DEFAULT 'PENDING',
  "moderation_reason" TEXT,
  "moderated_by_id" UUID,
  "moderated_at" TIMESTAMP(3),
  "anonymized_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("id"),
  CONSTRAINT "reviews_session_id_order_item_id_type_key" UNIQUE ("session_id", "order_item_id", "type")
);
CREATE INDEX "reviews_menu_item_id_status_idx" ON "reviews"("menu_item_id", "status");
CREATE INDEX "reviews_staff_id_created_at_idx" ON "reviews"("staff_id", "created_at");
CREATE INDEX "reviews_session_id_type_idx" ON "reviews"("session_id", "type");

-- CreateTable
CREATE TABLE "games" (
  "id" UUID NOT NULL,
  "code" TEXT NOT NULL,
  "name_en" TEXT NOT NULL,
  "name_bn" TEXT NOT NULL,
  "description_en" TEXT,
  "description_bn" TEXT,
  "min_players" INTEGER NOT NULL DEFAULT 2,
  "max_players" INTEGER NOT NULL DEFAULT 2,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("id"),
  UNIQUE ("code")
);

-- CreateTable
CREATE TABLE "game_rooms" (
  "id" UUID NOT NULL,
  "code" TEXT NOT NULL,
  "game_id" UUID NOT NULL,
  "host_table_id" UUID NOT NULL,
  "status" "GameRoomStatus" NOT NULL DEFAULT 'OPEN',
  "state" JSONB,
  "winner_table_id" UUID,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  "started_at" TIMESTAMP(3),
  "ended_at" TIMESTAMP(3),
  PRIMARY KEY ("id"),
  UNIQUE ("code")
);
CREATE INDEX "game_rooms_status_created_at_idx" ON "game_rooms"("status", "created_at");

-- CreateTable
CREATE TABLE "game_players" (
  "id" UUID NOT NULL,
  "room_id" UUID NOT NULL,
  "table_id" UUID NOT NULL,
  "session_id" UUID,
  "score" INTEGER NOT NULL DEFAULT 0,
  "result" "GamePlayerResult" NOT NULL DEFAULT 'NONE',
  "joined_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "left_at" TIMESTAMP(3),
  PRIMARY KEY ("id"),
  CONSTRAINT "game_players_room_id_table_id_key" UNIQUE ("room_id", "table_id")
);
CREATE INDEX "game_players_table_id_joined_at_idx" ON "game_players"("table_id", "joined_at");

-- CreateTable
CREATE TABLE "game_moves" (
  "id" UUID NOT NULL,
  "room_id" UUID NOT NULL,
  "player_id" UUID NOT NULL,
  "move_number" INTEGER NOT NULL,
  "payload" JSONB NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("id")
);
CREATE INDEX "game_moves_room_id_move_number_idx" ON "game_moves"("room_id", "move_number");

-- CreateTable
CREATE TABLE "coupons" (
  "id" UUID NOT NULL,
  "code" TEXT NOT NULL,
  "title_en" TEXT NOT NULL,
  "title_bn" TEXT,
  "description_en" TEXT,
  "description_bn" TEXT,
  "discount_type" "DiscountType" NOT NULL,
  "discount_value" DECIMAL(10,2) NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "valid_from" TIMESTAMP(3),
  "valid_to" TIMESTAMP(3),
  "issued_to_table_id" UUID,
  "issued_to_session_id" UUID,
  "issued_for_room_id" UUID,
  "min_bill_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "max_discount_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "issued_at" TIMESTAMP(3),
  "redeemed_at" TIMESTAMP(3),
  "redeemed_on_bill_id" UUID,
  "reversed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("id"),
  UNIQUE ("code"),
  UNIQUE ("issued_for_room_id")
);

-- CreateTable
CREATE TABLE "processed_webhook_events" (
  "id" UUID NOT NULL,
  "provider" "PaymentGateway" NOT NULL,
  "external_event_id" TEXT NOT NULL,
  "payment_id" UUID,
  "payload_hash" TEXT NOT NULL,
  "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "processed_at" TIMESTAMP(3),
  PRIMARY KEY ("id"),
  CONSTRAINT "processed_webhook_events_provider_external_event_id_key" UNIQUE ("provider", "external_event_id")
);
CREATE INDEX "processed_webhook_events_payment_id_idx" ON "processed_webhook_events"("payment_id");

-- CreateTable
CREATE TABLE "refunds" (
  "id" UUID NOT NULL,
  "payment_id" UUID NOT NULL,
  "bill_id" UUID NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "reason" TEXT NOT NULL,
  "status" "RefundStatus" NOT NULL DEFAULT 'REQUESTED',
  "requested_by_id" UUID NOT NULL,
  "approved_by_id" UUID,
  "second_approver_id" UUID,
  "mfa_verified" BOOLEAN NOT NULL DEFAULT false,
  "provider_reference" TEXT,
  "processed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("id")
);
CREATE INDEX "refunds_payment_id_status_idx" ON "refunds"("payment_id", "status");
CREATE INDEX "refunds_bill_id_idx" ON "refunds"("bill_id");

-- CreateTable
CREATE TABLE "reconciliation_runs" (
  "id" UUID NOT NULL,
  "business_date" TIMESTAMP(3) NOT NULL,
  "provider" "PaymentGateway" NOT NULL,
  "expected_amount" DECIMAL(12,2) NOT NULL,
  "settled_amount" DECIMAL(12,2) NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'BDT',
  "payment_count" INTEGER NOT NULL,
  "mismatch_count" INTEGER NOT NULL DEFAULT 0,
  "status" "ReconciliationStatus" NOT NULL DEFAULT 'RUNNING',
  "details" JSONB,
  "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finished_at" TIMESTAMP(3),
  PRIMARY KEY ("id"),
  CONSTRAINT "reconciliation_runs_business_date_provider_key" UNIQUE ("business_date", "provider")
);

-- CreateTable
CREATE TABLE "uploads" (
  "id" UUID NOT NULL,
  "purpose" "UploadPurpose" NOT NULL,
  "status" "UploadStatus" NOT NULL DEFAULT 'PENDING',
  "storage_key" TEXT NOT NULL,
  "public_url" TEXT,
  "original_name" TEXT,
  "detected_type" TEXT,
  "declared_type" TEXT,
  "size_bytes" INTEGER NOT NULL,
  "width" INTEGER,
  "height" INTEGER,
  "sha256" TEXT NOT NULL,
  "scan_engine" TEXT,
  "scan_result" TEXT,
  "quarantine_reason" TEXT,
  "uploaded_by_id" UUID,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "scanned_at" TIMESTAMP(3),
  PRIMARY KEY ("id"),
  UNIQUE ("storage_key")
);
CREATE INDEX "uploads_status_created_at_idx" ON "uploads"("status", "created_at");
CREATE INDEX "uploads_sha256_idx" ON "uploads"("sha256");

-- CreateTable
CREATE TABLE "daily_counters" (
  "business_date" TIMESTAMP(3) NOT NULL,
  "last_order_number" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("business_date")
);

ALTER TABLE "mfa_recovery_codes" ADD CONSTRAINT "mfa_recovery_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL;
ALTER TABLE "table_sessions" ADD CONSTRAINT "table_sessions_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "tables"("id") ON DELETE RESTRICT;
ALTER TABLE "table_sessions" ADD CONSTRAINT "table_sessions_activation_pin_issued_by_id_fkey" FOREIGN KEY ("activation_pin_issued_by_id") REFERENCES "users"("id") ON DELETE SET NULL;
ALTER TABLE "table_sessions" ADD CONSTRAINT "table_sessions_activated_by_id_fkey" FOREIGN KEY ("activated_by_id") REFERENCES "users"("id") ON DELETE SET NULL;
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "tables"("id") ON DELETE RESTRICT;
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL;
ALTER TABLE "activation_attempts" ADD CONSTRAINT "activation_attempts_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "tables"("id") ON DELETE CASCADE;
ALTER TABLE "activation_attempts" ADD CONSTRAINT "activation_attempts_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "table_sessions"("id") ON DELETE SET NULL;
ALTER TABLE "seating_requests" ADD CONSTRAINT "seating_requests_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "tables"("id") ON DELETE CASCADE;
ALTER TABLE "seating_requests" ADD CONSTRAINT "seating_requests_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "table_sessions"("id") ON DELETE SET NULL;
ALTER TABLE "seating_requests" ADD CONSTRAINT "seating_requests_resolved_by_id_fkey" FOREIGN KEY ("resolved_by_id") REFERENCES "users"("id") ON DELETE SET NULL;
ALTER TABLE "seating_request_budgets" ADD CONSTRAINT "seating_request_budgets_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "tables"("id") ON DELETE SET NULL;
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE RESTRICT;
ALTER TABLE "spicy_options" ADD CONSTRAINT "spicy_options_menu_item_id_fkey" FOREIGN KEY ("menu_item_id") REFERENCES "menu_items"("id") ON DELETE CASCADE;
ALTER TABLE "menu_item_add_ons" ADD CONSTRAINT "menu_item_add_ons_menu_item_id_fkey" FOREIGN KEY ("menu_item_id") REFERENCES "menu_items"("id") ON DELETE CASCADE;
ALTER TABLE "menu_item_add_ons" ADD CONSTRAINT "menu_item_add_ons_add_on_id_fkey" FOREIGN KEY ("add_on_id") REFERENCES "add_ons"("id") ON DELETE CASCADE;
ALTER TABLE "orders" ADD CONSTRAINT "orders_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "tables"("id") ON DELETE RESTRICT;
ALTER TABLE "orders" ADD CONSTRAINT "orders_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "table_sessions"("id") ON DELETE RESTRICT;
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE;
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_menu_item_id_fkey" FOREIGN KEY ("menu_item_id") REFERENCES "menu_items"("id") ON DELETE RESTRICT;
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_spicy_option_id_fkey" FOREIGN KEY ("spicy_option_id") REFERENCES "spicy_options"("id") ON DELETE SET NULL;
ALTER TABLE "order_item_add_ons" ADD CONSTRAINT "order_item_add_ons_order_item_id_fkey" FOREIGN KEY ("order_item_id") REFERENCES "order_items"("id") ON DELETE CASCADE;
ALTER TABLE "order_item_add_ons" ADD CONSTRAINT "order_item_add_ons_add_on_id_fkey" FOREIGN KEY ("add_on_id") REFERENCES "add_ons"("id") ON DELETE SET NULL;
ALTER TABLE "order_status_events" ADD CONSTRAINT "order_status_events_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE;
ALTER TABLE "order_status_events" ADD CONSTRAINT "order_status_events_order_item_id_fkey" FOREIGN KEY ("order_item_id") REFERENCES "order_items"("id") ON DELETE CASCADE;
ALTER TABLE "order_status_events" ADD CONSTRAINT "order_status_events_changed_by_id_fkey" FOREIGN KEY ("changed_by_id") REFERENCES "users"("id") ON DELETE SET NULL;
ALTER TABLE "waiter_calls" ADD CONSTRAINT "waiter_calls_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "tables"("id") ON DELETE RESTRICT;
ALTER TABLE "waiter_calls" ADD CONSTRAINT "waiter_calls_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "table_sessions"("id") ON DELETE CASCADE;
ALTER TABLE "waiter_calls" ADD CONSTRAINT "waiter_calls_acked_by_id_fkey" FOREIGN KEY ("acked_by_id") REFERENCES "users"("id") ON DELETE SET NULL;
ALTER TABLE "waiter_calls" ADD CONSTRAINT "waiter_calls_done_by_id_fkey" FOREIGN KEY ("done_by_id") REFERENCES "users"("id") ON DELETE SET NULL;
ALTER TABLE "bills" ADD CONSTRAINT "bills_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "table_sessions"("id") ON DELETE RESTRICT;
ALTER TABLE "bills" ADD CONSTRAINT "bills_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "tables"("id") ON DELETE RESTRICT;
ALTER TABLE "bills" ADD CONSTRAINT "bills_discount_approved_by_id_fkey" FOREIGN KEY ("discount_approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL;
ALTER TABLE "bills" ADD CONSTRAINT "bills_discount_second_approver_id_fkey" FOREIGN KEY ("discount_second_approver_id") REFERENCES "users"("id") ON DELETE SET NULL;
ALTER TABLE "payments" ADD CONSTRAINT "payments_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE RESTRICT;
ALTER TABLE "payments" ADD CONSTRAINT "payments_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "table_sessions"("id") ON DELETE RESTRICT;
ALTER TABLE "payments" ADD CONSTRAINT "payments_confirmed_by_id_fkey" FOREIGN KEY ("confirmed_by_id") REFERENCES "users"("id") ON DELETE SET NULL;
ALTER TABLE "payment_items" ADD CONSTRAINT "payment_items_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE CASCADE;
ALTER TABLE "payment_items" ADD CONSTRAINT "payment_items_order_item_id_fkey" FOREIGN KEY ("order_item_id") REFERENCES "order_items"("id") ON DELETE RESTRICT;
ALTER TABLE "bill_emails" ADD CONSTRAINT "bill_emails_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE CASCADE;
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_menu_item_id_fkey" FOREIGN KEY ("menu_item_id") REFERENCES "menu_items"("id") ON DELETE CASCADE;
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "users"("id") ON DELETE SET NULL;
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "tables"("id") ON DELETE SET NULL;
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "table_sessions"("id") ON DELETE SET NULL;
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL;
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_order_item_id_fkey" FOREIGN KEY ("order_item_id") REFERENCES "order_items"("id") ON DELETE SET NULL;
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_moderated_by_id_fkey" FOREIGN KEY ("moderated_by_id") REFERENCES "users"("id") ON DELETE SET NULL;
ALTER TABLE "game_rooms" ADD CONSTRAINT "game_rooms_game_id_fkey" FOREIGN KEY ("game_id") REFERENCES "games"("id") ON DELETE RESTRICT;
ALTER TABLE "game_rooms" ADD CONSTRAINT "game_rooms_host_table_id_fkey" FOREIGN KEY ("host_table_id") REFERENCES "tables"("id") ON DELETE RESTRICT;
ALTER TABLE "game_players" ADD CONSTRAINT "game_players_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "game_rooms"("id") ON DELETE CASCADE;
ALTER TABLE "game_players" ADD CONSTRAINT "game_players_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "tables"("id") ON DELETE RESTRICT;
ALTER TABLE "game_players" ADD CONSTRAINT "game_players_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "table_sessions"("id") ON DELETE SET NULL;
ALTER TABLE "game_moves" ADD CONSTRAINT "game_moves_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "game_rooms"("id") ON DELETE CASCADE;
ALTER TABLE "game_moves" ADD CONSTRAINT "game_moves_player_id_fkey" FOREIGN KEY ("player_id") REFERENCES "game_players"("id") ON DELETE CASCADE;
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_issued_to_table_id_fkey" FOREIGN KEY ("issued_to_table_id") REFERENCES "tables"("id") ON DELETE SET NULL;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE RESTRICT;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE RESTRICT;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_second_approver_id_fkey" FOREIGN KEY ("second_approver_id") REFERENCES "users"("id") ON DELETE SET NULL;
ALTER TABLE "uploads" ADD CONSTRAINT "uploads_uploaded_by_id_fkey" FOREIGN KEY ("uploaded_by_id") REFERENCES "users"("id") ON DELETE SET NULL;
