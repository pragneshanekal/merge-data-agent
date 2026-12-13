select
    r.sync_run_id,
    r.linked_account_id,
    a.customer_id,
    a.integration_slug,
    a.integration_category,
    a.is_test_account,
    r.started_at,
    r.started_at::date      as run_date,
    r.finished_at,
    r.status,
    r.error_type,
    r.records_synced,
    r.duration_seconds,
    r.has_clock_skew
from {{ ref('stg_app__sync_runs') }} r
left join {{ ref('dim_linked_account') }} a using (linked_account_id)
