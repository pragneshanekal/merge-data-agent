-- One row per status interval of a linked account: [valid_from, valid_to).
-- Events that share a timestamp are ordered by lsn, so a flap logged at one instant
-- becomes a zero-length interval instead of two overlapping ones.
select
    linked_account_id,
    customer_id,
    integration_slug,
    is_test_account,
    status,
    event_ts as valid_from,
    lead(event_ts) over (partition by linked_account_id order by event_ts, lsn) as valid_to
from {{ ref('stg_app__linked_account_events') }}
