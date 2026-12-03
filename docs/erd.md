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

    users {
        uuid id PK
        string email UK
        string password_hash
        string name
        enum role "ADMIN|CASHIER|WAITER|KITCHEN"
        boolean is_active
    }
    refresh_tokens {
        uuid id PK
        uuid user_id FK
        string token_hash UK
        datetime expires_at
        datetime revoked_at
    }
    dining_tables {
        uuid id PK
        int number UK
        string label
        string token UK "128-bit random, /t/{token} (browsing only)"
        datetime token_issued_at
        datetime token_revoked_at
        string pin_hash "argon2id, 4-digit card PIN"
        datetime pin_rotated_at
        int pin_fail_count
        datetime pin_locked_until
        enum status "FREE|OCCUPIED|BOOKED|BILL_REQUESTED|PAYING"
        boolean is_active
    }
    table_sessions {
        uuid id PK
        uuid table_id FK
        enum status "ACTIVE|CLOSED|EXPIRED"
        enum origin "GUEST_PIN|STAFF_OPEN"
        datetime started_at
        datetime last_seen_at
        datetime expires_at
        datetime closed_at
        string client_token_hash UK "URL fallback bearer, hashed"
        datetime client_token_expires_at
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
    restaurant_settings {
        int id PK "singleton = 1"
        string name_en
        string name_bn
        decimal vat_percent
        decimal service_charge_percent
        string wifi_ssid
        string wifi_password
        boolean games_enabled
        boolean require_table_pin
        int pin_max_attempts
        int pin_lock_minutes
        int cash_timeout_minutes
        json station_capacity "per-station cook slots"
        int session_ttl_minutes
        int booking_auto_release_minutes
    }
    audit_logs {
        uuid id PK
        uuid user_id FK
        string action
        string entity
        string entity_id
        json metadata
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
        enum status "PUBLISHED|HIDDEN|PENDING"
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

## Notes

- **Snapshots:** `order_items` and `order_item_add_ons` copy name/price at order time so menu edits never rewrite history. Bills snapshot VAT/service rates.
- **Soft deletes:** `menu_items.is_active`, `add_ons.is_active`, `categories.is_active`, `dining_tables.is_active`. Hard deletes are blocked once referenced by orders/payments.
- **Uniqueness:** `(business_date, order_number)` for human-friendly daily order numbers; `payments.idempotency_key`; `(gateway, gateway_transaction_id)` for webhook dedupe; `(session_id, order_item_id, type)` for one dish review per item per visit; `table_sessions.client_token_hash` so a URL session token maps to exactly one session. Deliberately **not** constrained: one open cash payment per bill (split-by-equal needs several), and restaurant/staff reviews per visit (Postgres treats NULLs as distinct) — both guarded in the service layer.
- **Indexes:** order queue `(status, placed_at)`, floor `(status)`, waiter calls `(status, created_at)` and `(session_id, created_at)` for rate limiting, bookings `(status, auto_release_at)` for the auto-release job, reviews `(menu_item_id, status)` for live menu ratings, `payments (status, expires_at)` for the cash/online expiry sweeper, `table_sessions (client_token_expires_at)` for token cleanup, `table_sessions (status, expires_at)` for session expiry.
- **Activation state lives on `dining_tables`** (`pin_hash`, `pin_fail_count`, `pin_locked_until`) rather than on the session, because the lockout must survive a guest clearing cookies or opening a fresh browser — it is a per-card counter, not a per-session one.
- **`client_token_hash` is cleared on session close**, so a shared or leaked URL stops working the moment the table is settled.
- **Cascade policy:** session/order children cascade on delete in dev only; production uses soft deletes and `RESTRICT` on anything referenced by payments.