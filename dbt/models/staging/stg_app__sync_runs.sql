with typed as (
    select
        sync_run_id,
        linked_account_id,
        cast(started_at as timestamp)    as started_at,
        cast(finished_at as timestamp)   as finished_at,
        lower(status)                    as status,
        error_type,
        cast(records_synced as integer)  as records_synced
    from {{ source('raw', 'app_sync_runs') }}
)

select
    *,
    finished_at < started_at as has_clock_skew,
    -- A run that "finishes before it starts" has a bad clock: its duration is unknown, not negative.
    case when finished_at >= started_at
         then date_diff('second', started_at, finished_at) end as duration_seconds
from typed
