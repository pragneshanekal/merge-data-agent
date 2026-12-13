-- One row per Merge Link session. Lost beacons mean an intermediate step may be
-- missing, so how far a session got is taken from the furthest step seen.
with events as (
    select * from {{ ref('stg_link__session_events') }}
),

sessions as (
    select
        session_id,
        any_value(customer_id)                                         as customer_id,
        max(integration_slug)                                          as integration_slug,
        min(event_ts)                                                  as started_at,
        max(step_rank)                                                 as furthest_step_rank,
        max(error_code)                                                as error_code,
        max(linked_account_id)                                         as linked_account_id,
        min(event_ts) filter (where step = 'linked')                   as linked_at,
        min(event_ts) filter (where step = 'first_sync_complete')      as first_sync_completed_at
    from events
    group by session_id
)

select
    s.session_id,
    s.customer_id,
    s.integration_slug,
    d.integration_category,
    s.started_at,
    s.started_at::date                                  as session_date,
    case s.furthest_step_rank
        when 1 then 'opened'
        when 2 then 'integration_selected'
        when 3 then 'credentials_submitted'
        when 4 then 'linked'
        when 5 then 'first_sync_complete'
    end                                                 as furthest_step,
    s.furthest_step_rank,
    s.furthest_step_rank >= 2                           as reached_integration_selected,
    s.furthest_step_rank >= 3                           as reached_credentials_submitted,
    s.furthest_step_rank >= 4                           as reached_linked,
    s.furthest_step_rank >= 5                           as reached_first_sync,
    s.error_code,
    s.linked_account_id,
    date_diff('minute', s.linked_at, s.first_sync_completed_at) as minutes_to_first_sync
from sessions s
left join {{ ref('dim_integration') }} d using (integration_slug)
