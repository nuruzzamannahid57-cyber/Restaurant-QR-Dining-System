# Entity-Relationship Diagram

PostgreSQL schema managed by Prisma (`apps/api/prisma/schema.prisma`). Money columns are `DECIMAL(12,2)`; timestamps are `timestamptz`. IDs are UUIDs unless noted.

## 1. Identity, floor and settings

```mermaid
erDiagram
    users ||--o{ refresh_tokens : "has"
    users ||--o{ audit_logs : "performs"
    users ||--o{ bookings : "creates"
    dining_tables ||--o{ table_sessions : "hosts"
    dining_tables ||--o{ bookings : "reserved by"
    dining_tables ||--o{ orders : "receives"
    dining_tables ||--o{ waiter_calls : "raises"
    dining_tables ||--o{ bills : "billed via"
    dining_tables ||--o{ activation_attempts : "logged"
    table_sessions ||--o{ activation_attempts : "logged"
    users ||--o{ mfa_recovery_codes : "holds"
    dining_tables ||--o{ seating_requests : "asked for"
    users ||--o{ seating_requests : "approves"
    seating_request_budgets ||--o{ seating_requests : "counted by"

    users {
        uuid id PK
        string email UK
        string password_hash "argon2id"
        string name
        enum role "ADMIN|CASHIER|WAITER|KITCHEN"
        boolean is_active
        boolean mfa_required
        boolean mfa_enabled
        string mfa_secret_encrypted "AES-GCM envelope"
        int failed_login_count
        datetime locked_until
        datetime password_changed_at
    }
    refresh_tokens {
        uuid id PK
        uuid user_id FK
        string token_hash UK
        string family_id "rotation family"
        datetime expires_at
        datetime revoked_at
        datetime last_used_at
        string device_label
    }
    dining_tables {
        uuid id PK
        int number UK
        string label
        string token UK "128-bit random, /t/{token} (browsing only)"
        datetime token_issued_at
        datetime token_revoked_at
        int activation_fail_count "raised only by table-associated IPs"
        datetime activation_locked_until
        enum status "FREE|OCCUPIED|BOOKED|BILL_REQUESTED|PAYING"
        boolean is_active
    }
    table_sessions {
        uuid id PK
        uuid table_id FK
        enum status "ACTIVE|CLOSED|EXPIRED"
        enum origin "STAFF_OPEN|GUEST_PIN"
        datetime started_at
        datetime last_seen_at
        datetime expires_at
        datetime closed_at
        string client_token_hash UK "URL fallback bearer, hashed"
        datetime client_token_expires_at
        string activation_pin_hash "argon2id, 6-digit per-seating"
        datetime activation_pin_expires_at
        datetime activation_pin_used_at
        uuid activation_pin_issued_by_id FK
        datetime activated_at
        uuid activated_by_id FK
        string activation_ip_hash
    }
    bookings {
        uuid id PK
        uuid table_id FK
        string customer_name
        string phone
        int party_size
        datetime booked_for
        int duration_minutes
        enum status "BOOKED|SEATED|CANCELLED|COMPLETED|NO_SHOW"
        datetime auto_release_at
    }
    activation_attempts {
        uuid id PK
        uuid table_id FK
        uuid session_id FK
        string ip_hash "HMAC, never raw"
        string device_hash
        enum outcome "SUCCESS|WRONG_PIN|EXPIRED_PIN|ALREADY_USED|LOCKED|RATE_LIMITED"
        int backoff_seconds
        datetime created_at
    }
    mfa_recovery_codes {
        uuid id PK
        uuid user_id FK
        string code_hash "argon2id"
        datetime used_at
    }
    seating_request_budgets {
        uuid id PK
        enum key_type "IP_ADDRESS|DEVICE_TABLE"
        string key_hash "HMAC(table+device) or HMAC(ip)"
        uuid table_id FK "set for DEVICE_TABLE"
        string label "fingerprint shown to staff"
        int declined_count
        int expired_count
        int approved_count
        datetime blocked_until
        string block_reason
        datetime last_seen_at
    }
    seating_requests {
        uuid id PK
        uuid table_id FK
        uuid session_id FK "set on approval"
        enum status "PENDING|APPROVED|DECLINED|EXPIRED|CANCELLED"
        enum source "VENUE|OFF_SITE"
        int party_size
        string ip_hash
        string budget_key_hash
        uuid resolved_by_id FK
        datetime resolved_at
        datetime expires_at "10-minute TTL"
        datetime created_at
    }
    restaurant_settings {
        int id PK "singleton = 1"
        string name_en
        string name_bn
        decimal vat_percent
        decimal service_charge_percent
        string wifi_ssid
        string wifi_password
        boolean games_enabled
        boolean allow_staff_open_table
        boolean allow_guest_pin_activation
        int pin_ttl_minutes
        int seating_request_cooldown_seconds "1 per 2 min per table"
        int seating_request_ttl_minutes
        int seating_request_ip_strike_limit
        int seating_request_ip_block_minutes
        string[] venue_ip_ranges "CIDRs = venue traffic"
        int trusted_proxy_hops
        int activation_max_attempts_per_ip
        int activation_table_lock_minutes
        int cash_timeout_minutes
        decimal large_cash_mfa_threshold
        decimal dual_control_refund_threshold
        int max_payment_attempts_per_session
        string[] admin_ip_allowlist
        int session_retention_days
        json station_capacity "per-station cook slots"
        int session_ttl_minutes
        int booking_auto_release_minutes
    }
    audit_logs {
        uuid id PK
        bigint seq UK "monotonic"
        uuid user_id FK
        string actor_type "STAFF|GUEST|SYSTEM"
        string action
        string entity
        string entity_id
        json before
        json after
        string request_id
        string prev_hash
        string hash "chain: H(prev_hash+row)"
        datetime created_at
    }
    daily_counters {
        date business_date PK
        int last_order_number
    }
```

## 2. Menu and ordering

```mermaid
erDiagram
    categories ||--o{ menu_items : "contains"
    menu_items ||--o{ spicy_options : "offers"
    menu_items ||--o{ menu_item_add_ons : "links"
    add_ons ||--o{ menu_item_add_ons : "linked by"
    table_sessions ||--o{ orders : "rounds"
    orders ||--o{ order_items : "contains"
    menu_items ||--o{ order_items : "ordered as"
    spicy_options ||--o{ order_items : "selected as"
    order_items ||--o{ order_item_add_ons : "has"
    add_ons ||--o{ order_item_add_ons : "snapshot of"
    orders ||--o{ order_status_events : "timeline"
    order_items ||--o{ order_status_events : "timeline"
    users ||--o{ order_status_events : "changes"
    table_sessions ||--o{ waiter_calls : "raises"
    users ||--o{ waiter_calls : "acks/completes"

    categories {
        uuid id PK
        string name_en
        string name_bn
        int sort_order
        boolean is_active
    }
    menu_items {
        uuid id PK
        uuid category_id FK
        string name_en
        string name_bn
        decimal price
        int prep_time_minutes
        enum station "MAIN|GRILL|FRYER|DRINKS|DESSERT"
        boolean is_veg
        boolean is_available "live toggle"
        boolean is_active "soft delete"
        string available_from "HH:mm"
        string available_to "HH:mm"
        decimal avg_rating "cached"
        int review_count "cached"
    }
    spicy_options {
        uuid id PK
        uuid menu_item_id FK
        string name_en
        string name_bn
        boolean is_default
    }
    add_ons {
        uuid id PK
        string name_en
        string name_bn
        decimal price
        boolean is_available
        boolean is_active
    }
    menu_item_add_ons {
        uuid menu_item_id PK
        uuid add_on_id PK
        int sort_order
    }
    orders {
        uuid id PK
        int order_number "unique per business_date"
        date business_date
        uuid table_id FK
        uuid session_id FK
        int round_number
        enum status "PLACED..SERVED|CANCELLED"
        int estimated_minutes
        datetime estimated_ready_at
        datetime placed_at
    }
    order_items {
        uuid id PK
        uuid order_id FK
        uuid menu_item_id FK
        string name_en_snapshot
        decimal unit_price "snapshot"
        int quantity
        uuid spicy_option_id FK
        string spicy_label_snapshot
        string special_note
        enum status "PLACED..SERVED|CANCELLED"
        int estimated_minutes
    }
    order_item_add_ons {
        uuid id PK
        uuid order_item_id FK
        uuid add_on_id FK
        string name_en_snapshot
        decimal unit_price "snapshot"
        int quantity
    }
    order_status_events {
        uuid id PK
        uuid order_id FK
        uuid order_item_id FK
        enum from_status
        enum to_status
        uuid changed_by_id FK
        datetime created_at
    }
    waiter_calls {
        uuid id PK
        uuid table_id FK
        uuid session_id FK
        enum reason "WATER|HELP|BILL|OTHER"
        enum status "PENDING|ACKNOWLEDGED|DONE|CANCELLED"
        uuid acked_by_id FK
        uuid done_by_id FK
        datetime created_at
    }
```

## 3. Billing, payments, reviews

```mermaid
erDiagram
    table_sessions ||--|| bills : "one open bill"
    dining_tables ||--o{ bills : "billed to"
    bills ||--o{ payments : "settled by"
    bills ||--o{ bill_emails : "emailed as"
    table_sessions ||--o{ payments : "pays"
    payments ||--o{ payment_items : "allocates"
    order_items ||--o{ payment_items : "paid via"
    users ||--o{ payments : "confirms cash"
    menu_items ||--o{ reviews : "rated in"
    users ||--o{ reviews : "staff rating"
    users ||--o{ reviews : "moderates"
    table_sessions ||--o{ reviews : "writes"
    orders ||--o{ reviews : "context"
    order_items ||--o{ reviews : "dish review"

    bills {
        uuid id PK
        uuid session_id FK "unique"
        uuid table_id FK
        enum status "OPEN|REQUESTED|PARTIALLY_PAID|PAID|VOID"
        decimal subtotal
        decimal vat_percent "snapshot"
        decimal vat_amount
        decimal service_charge_percent "snapshot"
        decimal service_charge_amount
        decimal discount_amount
        decimal total
        decimal amount_paid
        datetime requested_at
        datetime paid_at
    }
    payments {
        uuid id PK
        uuid bill_id FK
        uuid session_id FK
        enum method "BKASH|NAGAD|ROCKET|BANK|CARD|CASH"
        enum gateway "SSLCOMMERZ|AAMARPAY|MOCK|NONE"
        enum status "INITIATED|PENDING|SUCCESS|FAILED|CANCELLED|REFUNDED"
        decimal amount
        string idempotency_key UK
        string gateway_transaction_id
        enum split_type "NONE|ITEMS|EQUAL"
        int split_share_index
        int split_share_count
        uuid confirmed_by_id FK
        datetime paid_at
        datetime expires_at "cash TTL + abandoned online"
        datetime cancelled_at
        string cancel_reason
        boolean step_up_verified
        int attempt_number
        decimal gateway_amount "asserted by gateway"
        boolean amount_matches
    }
    payment_items {
        uuid id PK
        uuid payment_id FK
        uuid order_item_id FK
        int quantity
        decimal amount
    }
    bill_emails {
        uuid id PK
        uuid bill_id FK
        string email
        enum status "QUEUED|SENT|FAILED"
        string provider_message_id
        datetime sent_at
    }
    reviews {
        uuid id PK
        enum type "DISH|RESTAURANT|STAFF"
        uuid menu_item_id FK
        uuid staff_id FK
        uuid session_id FK
        uuid order_id FK
        uuid order_item_id FK
        int rating "1..5"
        string comment
        boolean is_anonymous
        enum status "PENDING|PUBLISHED|HIDDEN"
        string moderation_reason
        datetime anonymized_at
        uuid moderated_by_id FK
    }
```

## 4. Games and prizes

```mermaid
erDiagram
    games ||--o{ game_rooms : "played as"
    game_rooms ||--o{ game_players : "seats"
    game_rooms ||--o{ game_moves : "records"
    game_players ||--o{ game_moves : "makes"
    dining_tables ||--o{ game_rooms : "hosts"
    dining_tables ||--o{ game_players : "joins as"
    table_sessions ||--o{ game_players : "joins as"
    dining_tables ||--o{ coupons : "prize for"

    games {
        uuid id PK
        string code UK "TICTACTOE|TRIVIA|RPS|MEMORY"
        string name_en
        string name_bn
        int min_players
        int max_players
        boolean is_active
    }
    game_rooms {
        uuid id PK
        string code UK "short join code"
        uuid game_id FK
        uuid host_table_id FK
        enum status "OPEN|IN_PROGRESS|FINISHED|CLOSED"
        json state "authoritative"
        uuid winner_table_id
        datetime created_at
        datetime ended_at
    }
    game_players {
        uuid id PK
        uuid room_id FK
        uuid table_id FK
        uuid session_id FK
        int score
        enum result "NONE|WIN|LOSS|DRAW"
        datetime joined_at
        datetime left_at
    }
    game_moves {
        uuid id PK
        uuid room_id FK
        uuid player_id FK
        int move_number
        json payload
        datetime created_at
    }
    coupons {
        uuid id PK
        string code UK
        string title_en
        string title_bn
        enum discount_type "PERCENT|FLAT"
        decimal discount_value
        uuid issued_to_table_id FK
        datetime valid_to
        datetime redeemed_at
    }
```

## 5. Security and operations

```mermaid
erDiagram
    payments ||--o{ refunds : "reversed by"
    bills ||--o{ refunds : "reversed on"
    users ||--o{ refunds : "requests/approves"
    users ||--o{ mfa_recovery_codes : "holds"
    users ||--o{ uploads : "uploads"
    payments ||--o{ processed_webhook_events : "confirmed by"
    dining_tables ||--o{ activation_attempts : "logged"
    table_sessions ||--o{ activation_attempts : "logged"

    refunds {
        uuid id PK
        uuid payment_id FK
        uuid bill_id FK
        decimal amount
        string reason "mandatory"
        enum status "REQUESTED|APPROVED|REJECTED|PROCESSED"
        uuid requested_by_id FK
        uuid approved_by_id FK
        uuid second_approver_id FK "dual control"
        boolean mfa_verified
        datetime processed_at
    }
    processed_webhook_events {
        uuid id PK
        enum provider "SSLCOMMERZ|AAMARPAY|MOCK"
        string external_event_id UK "replay guard"
        uuid payment_id FK
        string payload_hash
        datetime received_at
    }
    reconciliation_runs {
        uuid id PK
        date business_date UK
        enum provider UK
        decimal expected_amount
        decimal settled_amount
        int mismatch_count
        enum status "RUNNING|MATCHED|MISMATCH|FAILED"
        json details
    }
    uploads {
        uuid id PK
        enum purpose "MENU_ITEM|CATEGORY|RESTAURANT_LOGO"
        enum status "PENDING|SCANNING|CLEAN|QUARANTINED|REJECTED"
        string storage_key UK
        string detected_type "magic bytes"
        int size_bytes
        string sha256
        string scan_result
        uuid uploaded_by_id FK
    }
```

## Notes

- **Snapshots:** `order_items` and `order_item_add_ons` copy name/price at order time so menu edits never rewrite history. Bills snapshot VAT/service rates.
- **Soft deletes:** `menu_items.is_active`, `add_ons.is_active`, `categories.is_active`, `dining_tables.is_active`. Hard deletes are blocked once referenced by orders/payments.
- **Uniqueness:** `(business_date, order_number)` for human-friendly daily order numbers; `payments.idempotency_key`; `(gateway, gateway_transaction_id)` for webhook dedupe; `(session_id, order_item_id, type)` for one dish review per item per visit; `table_sessions.client_token_hash` so a URL session token maps to exactly one session. Deliberately **not** constrained: one open cash payment per bill (split-by-equal needs several), and restaurant/staff reviews per visit (Postgres treats NULLs as distinct) — both guarded in the service layer.
- **Indexes:** order queue `(status, placed_at)`, floor `(status)`, waiter calls `(status, created_at)` and `(session_id, created_at)` for rate limiting, bookings `(status, auto_release_at)` for the auto-release job, reviews `(menu_item_id, status)` for live menu ratings, `payments (status, expires_at)` for the cash/online expiry sweeper, `table_sessions (client_token_expires_at)` for token cleanup, `table_sessions (status, expires_at)` for session expiry.
- **Activation state lives on `dining_tables`** (`pin_hash`, `pin_fail_count`, `pin_locked_until`) rather than on the session, because the lockout must survive a guest clearing cookies or opening a fresh browser — it is a per-card counter, not a per-session one.
- **`client_token_hash` is cleared on session close**, so a shared or leaked URL stops working the moment the table is settled.
- **Seating budgets (D-24/D-25):** `seating_request_budgets` is keyed by `(keyType, keyHash)` — `IP_ADDRESS` + HMAC(ip) for off-site traffic, `DEVICE_TABLE` + HMAC(tableId:deviceId) for venue traffic, with `table_id` set so a venue block can never be mistaken for an address block. Venue traffic never creates an `IP_ADDRESS` row. The console reads the same row enforcement uses, so displayed counts and blocks cannot drift. Approval clears `blocked_until`; counts persist for staff context and reset on override.
- **Traffic classification (D-25/D-26):** `seating_requests.source` records `VENUE`/`OFF_SITE` and is indexed with `status` and `created_at` for the on-site-first queue ordering; `restaurant_settings.venue_ip_ranges` holds the CIDRs and `trusted_proxy_hops` bounds header parsing, while the trusted proxy CIDRs themselves live in env so they cannot be widened from the admin UI.
- **Seating requests (D-23):** `seating_requests` is pre-session by design (`session_id` is null until approval fills it), indexed on `(table_id, created_at)` for the 2-minute cooldown check and `(status, expires_at)` for the expiry sweep.
- **Security tables (round 2):** `activation_attempts` (per-IP + per-table lockout history, hashed IPs), `mfa_recovery_codes`, `processed_webhook_events` (unique `(provider, external_event_id)` — replay store), `refunds` (dual control), `reconciliation_runs` (nightly settlement compare), `uploads` (magic-byte + ClamAV lifecycle). See `docs/security.md`.
- **Hash-chained audit:** `audit_logs.seq` is a monotonic `BigInt`, `hash` covers the row plus `prev_hash`, and the app role has no `UPDATE`/`DELETE` grant on the table. Chain verification is a job and an admin endpoint.
- **PIN state moved off the table:** activation codes live on `table_sessions` (`activation_pin_hash`, TTL, single-use, issuer) because they belong to one seating; `dining_tables` keeps only short-lived, IP-scoped lockout counters.
- **Cascade policy:** session/order children cascade on delete in dev only; production uses soft deletes and `RESTRICT` on anything referenced by payments.
